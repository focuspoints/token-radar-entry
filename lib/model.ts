// Token Launch Radar — empirical pre-token valuation model and universe classifier.
// Standard library / pure TypeScript (Node 22 erasable syntax, zero dependencies).

export interface ProtocolRecord {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface SnapshotInput {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: ProtocolRecord[];
  watchlist: string[];
}

export type RadarCohort = 'watchlist' | 'ecosystem' | 'early';

export interface CategoryBenchmark {
  category: string;
  live_peer_count: number;
  raw_median_multiple: number | null;
  shrunk_multiple: number;
}

export interface ValuationBreakdown {
  category_multiple: number;
  category_peer_count: number;
  momentum_pct: number;
  momentum_multiplier: number;
  age_days: number;
  age_imputed: boolean;
  maturity_multiplier: number;
  chain_count: number;
  chain_multiplier: number;
}

export interface FarmStepDetail {
  action: string;
  description: string;
  estimated_cost_usd: string;
  time_commitment: string;
}

export interface RankedProtocol {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  cohort: RadarCohort;
  on_watchlist: boolean;
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number;
  implied_value_usd: number;
  valuation: ValuationBreakdown;
  farm_steps: string[];
  farm_plan: FarmStepDetail[];
}

export interface LiveTokenPeer {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  symbol: string | null;
  tvl_usd: number;
  mcap_usd: number;
  mcap_to_tvl: number;
  change_7d: number | null;
}

export interface UniverseCounts {
  snapshot_total: number;
  live_token_separated: number;
  live_with_mcap: number;
  excluded_non_farmable: number;
  ranked_total: number;
  watchlist_total: number;
  ecosystem_total: number;
  early_total: number;
}

export const MODEL_PARAMS = {
  version: 'empirical-radar-v1',
  peer_ratio_floor: 0.05,
  peer_ratio_cap: 1.15,
  shrinkage_prior_peers: 5,
  category_multiple_min: 0.1,
  category_multiple_max: 0.85,
  momentum_clamp_min: -60,
  momentum_clamp_max: 150,
  momentum_scale_pct: 35,
  momentum_amplitude: 0.35,
  maturity_floor: 0.72,
  maturity_span: 0.48,
  maturity_horizon_days: 730,
  chain_log_weight: 0.06,
  chain_log_cap: 3,
  max_implied_value_usd: 100_000_000_000_000,
} as const;

const EXCLUDED_CATEGORIES = new Set<string>([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const WRAPPED_OR_STAKED_RE = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX_RE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function medianOf(sortedValues: number[]): number {
  const n = sortedValues.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sortedValues[mid]! : (sortedValues[mid - 1]! + sortedValues[mid]!) / 2;
}

export function daysBetweenUtc(startIso: string | null, endIso: string): number | null {
  if (!startIso) return null;
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  return Math.max(0, Math.floor((endMs - startMs) / 86_400_000));
}

export function parseSnapshotInput(rawJson: string): SnapshotInput {
  const parsed = JSON.parse(rawJson) as Partial<SnapshotInput>;
  if (!parsed || typeof parsed.as_of !== 'string' || !Array.isArray(parsed.protocols) || !Array.isArray(parsed.watchlist)) {
    throw new Error('Invalid snapshot.json: expected as_of, protocols[], and watchlist[]');
  }
  return {
    as_of: parsed.as_of,
    source: typeof parsed.source === 'string' ? parsed.source : 'DefiLlama protocols snapshot',
    floor_usd: typeof parsed.floor_usd === 'number' ? parsed.floor_usd : 50_000_000,
    protocols: parsed.protocols,
    watchlist: parsed.watchlist,
  };
}

export function hasRecordedToken(protocol: ProtocolRecord): boolean {
  return protocol.gecko_id !== null || protocol.symbol !== null || protocol.mcap_usd !== null;
}

export function isNonFarmableDerivative(protocol: ProtocolRecord): boolean {
  const cat = protocol.category ?? '';
  if (EXCLUDED_CATEGORIES.has(cat)) return true;
  if (WRAPPED_OR_STAKED_RE.test(protocol.name)) return true;
  if (EXCHANGE_PREFIX_RE.test(protocol.name)) return true;
  return false;
}

export function calibrateCategoryMultiples(protocols: ProtocolRecord[]): {
  globalMedian: number;
  byCategory: Map<string, CategoryBenchmark>;
  benchmarks: CategoryBenchmark[];
  livePeers: LiveTokenPeer[];
} {
  const allRatios: number[] = [];
  const grouped = new Map<string, number[]>();
  const livePeers: LiveTokenPeer[] = [];

  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const rawRatio = p.mcap_usd / p.tvl_usd;
    const winsorized = clamp(rawRatio, MODEL_PARAMS.peer_ratio_floor, MODEL_PARAMS.peer_ratio_cap);
    const cat = p.category ?? 'Other';
    allRatios.push(winsorized);
    const list = grouped.get(cat) ?? [];
    list.push(winsorized);
    grouped.set(cat, list);
    livePeers.push({
      slug: p.slug,
      name: p.name,
      category: cat,
      chains: p.chains,
      symbol: p.symbol,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      mcap_to_tvl: roundTo(rawRatio, 3),
      change_7d: p.change_7d,
    });
  }

  allRatios.sort((a, b) => a - b);
  const globalMedian = allRatios.length > 0 ? roundTo(medianOf(allRatios), 4) : 0.25;
  const byCategory = new Map<string, CategoryBenchmark>();
  const k = MODEL_PARAMS.shrinkage_prior_peers;

  const allCategories = new Set<string>(grouped.keys());
  for (const p of protocols) {
    allCategories.add(p.category ?? 'Other');
  }

  for (const cat of [...allCategories].sort()) {
    const arr = grouped.get(cat);
    if (arr && arr.length > 0) {
      arr.sort((a, b) => a - b);
      const rawMed = medianOf(arr);
      const shrunk = (arr.length * rawMed + k * globalMedian) / (arr.length + k);
      byCategory.set(cat, {
        category: cat,
        live_peer_count: arr.length,
        raw_median_multiple: roundTo(rawMed, 3),
        shrunk_multiple: roundTo(clamp(shrunk, MODEL_PARAMS.category_multiple_min, MODEL_PARAMS.category_multiple_max), 3),
      });
    } else {
      byCategory.set(cat, {
        category: cat,
        live_peer_count: 0,
        raw_median_multiple: null,
        shrunk_multiple: roundTo(clamp(globalMedian, MODEL_PARAMS.category_multiple_min, MODEL_PARAMS.category_multiple_max), 3),
      });
    }
  }

  livePeers.sort((a, b) => b.mcap_usd - a.mcap_usd || a.slug.localeCompare(b.slug));

  const benchmarks = [...byCategory.values()].sort(
    (a, b) => b.live_peer_count - a.live_peer_count || b.shrunk_multiple - a.shrunk_multiple || a.category.localeCompare(b.category),
  );

  return { globalMedian, byCategory, benchmarks, livePeers };
}

export function computeImpliedValue(
  protocol: ProtocolRecord,
  asOf: string,
  medianAgeDays: number,
  benchmark: CategoryBenchmark,
): { impliedValueUsd: number; valuation: ValuationBreakdown } {
  const momentumRaw = protocol.change_7d ?? 0;
  const momentumClamped = clamp(momentumRaw, MODEL_PARAMS.momentum_clamp_min, MODEL_PARAMS.momentum_clamp_max);
  const momentumMult = 1 + MODEL_PARAMS.momentum_amplitude * Math.tanh(momentumClamped / MODEL_PARAMS.momentum_scale_pct);

  const computedAge = daysBetweenUtc(protocol.listed_at, asOf);
  const ageDays = computedAge ?? medianAgeDays;
  const ageImputed = computedAge === null;
  const maturityMult =
    MODEL_PARAMS.maturity_floor +
    (Math.min(ageDays, MODEL_PARAMS.maturity_horizon_days) / MODEL_PARAMS.maturity_horizon_days) * MODEL_PARAMS.maturity_span;

  const chainCount = Math.max(1, protocol.chains.length);
  const chainMult = 1 + MODEL_PARAMS.chain_log_weight * Math.min(Math.log2(chainCount), MODEL_PARAMS.chain_log_cap);

  const rawValue = protocol.tvl_usd * benchmark.shrunk_multiple * momentumMult * maturityMult * chainMult;
  const impliedValueUsd = Math.min(MODEL_PARAMS.max_implied_value_usd, Math.max(1, Math.round(rawValue)));

  return {
    impliedValueUsd,
    valuation: {
      category_multiple: benchmark.shrunk_multiple,
      category_peer_count: benchmark.live_peer_count,
      momentum_pct: roundTo(momentumRaw, 2),
      momentum_multiplier: roundTo(momentumMult, 3),
      age_days: ageDays,
      age_imputed: ageImputed,
      maturity_multiplier: roundTo(maturityMult, 3),
      chain_count: chainCount,
      chain_multiplier: roundTo(chainMult, 3),
    },
  };
}

interface ChainEconomics {
  gasToken: string;
  txGasLabel: string;
  bridgeLabel: string;
  bridgeGasLabel: string;
  lowFee: boolean;
}

function getChainEconomics(chain: string): ChainEconomics {
  const c = chain.toLowerCase();
  if (c === 'ethereum') {
    return {
      gasToken: 'ETH',
      txGasLabel: '$3-$12 gas',
      bridgeLabel: 'direct Ethereum mainnet wallet',
      bridgeGasLabel: '$4-$15 gas',
      lowFee: false,
    };
  }
  if (c === 'solana') {
    return {
      gasToken: 'SOL',
      txGasLabel: '<$0.05 gas',
      bridgeLabel: 'Solana wallet or Wormhole/CCTP bridge',
      bridgeGasLabel: '$1-$4 bridge + <$0.05 gas',
      lowFee: true,
    };
  }
  if (c === 'bitcoin') {
    return {
      gasToken: 'BTC',
      txGasLabel: '$2-$8 network fee',
      bridgeLabel: 'self-custody Bitcoin wallet',
      bridgeGasLabel: '$2-$8 network fee',
      lowFee: false,
    };
  }
  if (c === 'tron') {
    return {
      gasToken: 'TRX',
      txGasLabel: '$1-$3 energy fee',
      bridgeLabel: 'Tron wallet funded with TRX + USDT',
      bridgeGasLabel: '$1-$3 energy fee',
      lowFee: true,
    };
  }
  if (c === 'sui' || c === 'aptos' || c === 'ton' || c === 'stellar' || c === 'cardano' || c === 'bittensor') {
    return {
      gasToken: chain,
      txGasLabel: '<$0.10 gas',
      bridgeLabel: `native ${chain} wallet`,
      bridgeGasLabel: '$1-$5 transfer fee',
      lowFee: true,
    };
  }
  return {
    gasToken: c === 'binance' ? 'BNB' : c === 'avalanche' ? 'AVAX' : c === 'polygon' ? 'POL' : 'ETH',
    txGasLabel: '$0.10-$0.80 gas',
    bridgeLabel: `canonical bridge to ${chain}`,
    bridgeGasLabel: '$1-$6 bridge + <$0.50 gas',
    lowFee: true,
  };
}

function pickPrimaryChains(chains: string[]): { primary: string; secondary: string | null; listLabel: string } {
  if (chains.length === 0) {
    return { primary: 'Ethereum', secondary: null, listLabel: 'Ethereum' };
  }
  // Prefer a low-fee chain when available alongside Ethereum so small farmers are not priced out by L1 gas.
  const lowFeeFirst = chains.find((c) => getChainEconomics(c).lowFee);
  const primary = lowFeeFirst ?? chains[0]!;
  const secondary = chains.find((c) => c !== primary) ?? null;
  const shown = chains.slice(0, 3);
  const listLabel = chains.length > 3 ? `${shown.join(', ')} (+${chains.length - 3} more)` : shown.join(', ');
  return { primary, secondary, listLabel };
}

function capitalTier(tvlUsd: number, onWatchlist: boolean): { depositRange: string; swapSize: string } {
  if (onWatchlist && tvlUsd >= 500_000_000) {
    return { depositRange: '$500-$2,500 working capital', swapSize: '$250-$1,000 per trade' };
  }
  if (onWatchlist || tvlUsd >= 50_000_000) {
    return { depositRange: '$250-$1,000 working capital', swapSize: '$150-$500 per trade' };
  }
  return { depositRange: '$100-$400 working capital', swapSize: '$50-$250 per trade' };
}

function formatStepLine(detail: FarmStepDetail): string {
  const line = `[${detail.action}] ${detail.description} (Est. cost: ${detail.estimated_cost_usd}; Time: ${detail.time_commitment}).`;
  return line.length <= 600 ? line : `${line.slice(0, 596).trimEnd()}...).`;
}

function possessive(name: string): string {
  return name.endsWith('s') || name.endsWith('S') ? `${name}'` : `${name}'s`;
}

export function buildFarmPlan(protocol: ProtocolRecord, onWatchlist: boolean): {
  farm_plan: FarmStepDetail[];
  farm_steps: string[];
} {
  const { primary, secondary, listLabel } = pickPrimaryChains(protocol.chains);
  const econ = getChainEconomics(primary);
  const tier = capitalTier(protocol.tvl_usd, onWatchlist);
  const cat = (protocol.category ?? 'DeFi').toLowerCase();
  const name = protocol.name;
  const namePos = possessive(name);
  const steps: FarmStepDetail[] = [];

  // Step 1: Chain funding & wallet preparation
  steps.push({
    action: 'Fund & Bridge',
    description: `Prepare a dedicated non-custodial wallet on ${primary} via ${econ.bridgeLabel} with ${econ.gasToken} for gas and ${tier.depositRange} in USDC or native collateral${secondary ? `; keep a small gas reserve on ${secondary} for cross-chain eligibility` : ''}`,
    estimated_cost_usd: `${econ.bridgeGasLabel} + ${tier.depositRange} (recoverable)`,
    time_commitment: '10-15 min one-time setup',
  });

  // Steps 2 & 3: Category-tailored core on-chain actions
  if (cat.includes('risk curator') || cat.includes('capital allocator') || cat.includes('yield') || cat.includes('farm') || cat.includes('cdp manager')) {
    steps.push({
      action: 'Deposit Vault',
      description: `Deposit USDC, ETH, or stablecoin collateral into ${namePos} highest-liquidity curated vault on ${primary} to accrue time-weighted TVL share and vault points`,
      estimated_cost_usd: `${econ.txGasLabel} + 0.05%-0.20% slippage`,
      time_commitment: '5 min deposit, hold 45-90 days',
    });
    steps.push({
      action: 'Compound & Rebalance',
      description: `Split a secondary allocation across a second ${name} vault${secondary ? ` on ${secondary}` : ` on ${primary}`} and claim or auto-compound accrued yield every two weeks to log distinct active epochs`,
      estimated_cost_usd: `${econ.txGasLabel} per bi-weekly tx (~$2-$15/mo)`,
      time_commitment: '10 min every 2 weeks over 6-12 weeks',
    });
  } else if (cat.includes('dex') || cat.includes('otc') || cat.includes('liquidity manager')) {
    steps.push({
      action: 'Swap & Route',
      description: `Execute organic spot swaps (${tier.swapSize}) across ${namePos} top pools on ${primary} across at least 3 distinct trading pairs to build non-sybil volume history`,
      estimated_cost_usd: `$1-$6 swap fees + ${econ.txGasLabel} per session`,
      time_commitment: '10 min weekly across 6-8 weeks',
    });
    steps.push({
      action: 'Provide LP',
      description: `Seed a tight-range or correlated-pair liquidity position on ${name} (${primary}) and leave it active across multiple snapshot windows to qualify for LP fee-tier multipliers`,
      estimated_cost_usd: `${econ.txGasLabel} + IL risk on ${tier.depositRange}`,
      time_commitment: '10 min setup, hold 30-60 days',
    });
  } else if (cat.includes('lending') || cat.includes('cdp') || cat.includes('collateral') || cat.includes('uncollateralized') || cat.includes('leveraged')) {
    steps.push({
      action: 'Supply Collateral',
      description: `Supply blue-chip collateral (${tier.depositRange}) into ${namePos} primary money market on ${primary} to begin accumulating continuous supply-side points`,
      estimated_cost_usd: `${econ.txGasLabel} (collateral recoverable)`,
      time_commitment: '5-10 min setup, hold 45-90 days',
    });
    steps.push({
      action: 'Borrow Conservatively',
      description: `Borrow 25%-35% LTV in stablecoins against your ${name} collateral on ${primary} (keeping health factor above 2.0) and repay partially every 2 weeks to capture borrow-side incentive boosts`,
      estimated_cost_usd: `3%-7% net borrow APR + ${econ.txGasLabel}`,
      time_commitment: '10 min bi-weekly monitoring over 60 days',
    });
  } else if (cat.includes('derivative') || cat.includes('options') || cat.includes('prediction') || cat.includes('interest rate')) {
    steps.push({
      action: 'Trade & Open Interest',
      description: `Deposit margin into ${name} on ${primary} and place low-leverage (1x-2x) hedged or directional positions (${tier.swapSize}) held past funding intervals to register genuine open interest`,
      estimated_cost_usd: `$3-$12 trading fees + ${econ.txGasLabel}`,
      time_commitment: '15 min twice weekly over 4-8 weeks',
    });
    steps.push({
      action: 'Vault / LP Margin',
      description: `Allocate a steady share of ${tier.depositRange} into ${namePos} counterparty liquidity vault or market-making pool on ${primary} to earn passive maker volume credit`,
      estimated_cost_usd: `${econ.txGasLabel} + vault PnL variance`,
      time_commitment: '5 min deposit, hold 30-60 days',
    });
  } else if (cat.includes('rwa') || cat.includes('basis') || cat.includes('stablecoin') || cat.includes('cedefi') || cat.includes('insurance')) {
    steps.push({
      action: 'Mint & Hold',
      description: `Mint or subscribe into ${namePos} yield-bearing or RWA-backed receipt token on ${primary} using ${tier.depositRange} so your address holds a continuous on-chain balance`,
      estimated_cost_usd: `$1-$5 mint/swap spread + ${econ.txGasLabel}`,
      time_commitment: '10 min setup, hold 60-90 days',
    });
    steps.push({
      action: 'Deploy Composable Receipt',
      description: `Stake or pair ${namePos} receipt token in an approved DeFi integration${secondary ? ` on ${secondary} or ${primary}` : ` on ${primary}`} to stack ecosystem points alongside base yield`,
      estimated_cost_usd: `${econ.txGasLabel} + 0.1% pool entry spread`,
      time_commitment: '10 min setup, review every 3 weeks',
    });
  } else if (cat.includes('restaking') || cat.includes('staking') || cat.includes('anchor btc') || cat.includes('decentralized btc')) {
    steps.push({
      action: 'Stake & Delegate',
      description: `Stake native or liquid collateral (${tier.depositRange}) into ${name} on ${primary} and delegate to an active operator or curator vault to accumulate continuous staking epochs`,
      estimated_cost_usd: `${econ.txGasLabel} (principal subject to unbonding period)`,
      time_commitment: '10 min setup, stake 60-90 days',
    });
    steps.push({
      action: 'Multi-Operator Split',
      description: `Diversify at least 20% of your ${name} stake across a second vault or collateral asset on ${listLabel} to qualify for multi-pool snapshot criteria`,
      estimated_cost_usd: `${econ.txGasLabel} per reallocation`,
      time_commitment: '10 min monthly check-in',
    });
  } else {
    steps.push({
      action: 'Core Protocol Usage',
      description: `Interact directly with ${namePos} flagship contracts on ${primary} using ${tier.depositRange}, maintaining an active on-chain balance across multiple weekly snapshot blocks`,
      estimated_cost_usd: `${econ.txGasLabel} + $1-$5 protocol fees`,
      time_commitment: '15 min setup, hold 45-60 days',
    });
    steps.push({
      action: 'Repeat Epoch Activity',
      description: `Log at least 4 distinct on-chain interactions with ${name} across separate calendar weeks${secondary ? ` spanning ${primary} and ${secondary}` : ` on ${primary}`} to avoid single-tx sybil filters`,
      estimated_cost_usd: `${econ.txGasLabel} per tx (~$2-$12 total)`,
      time_commitment: '10 min weekly over 4-6 weeks',
    });
  }

  // Step 4: Cross-chain or loyalty/quest/referral verification
  if (secondary) {
    steps.push({
      action: 'Multi-Chain Footprint',
      description: `Mirror a smaller position ($50-$150) on ${namePos} ${secondary} deployment in addition to ${primary} so your wallet qualifies even if a future launch weights multi-chain users across ${listLabel}`,
      estimated_cost_usd: `${getChainEconomics(secondary).bridgeGasLabel} + $50-$150 (recoverable)`,
      time_commitment: '15 min setup, hold 30+ days',
    });
  } else {
    steps.push({
      action: 'Points & Quest Check',
      description: `Connect your ${primary} farming address to ${namePos} official points dashboard, enroll in any active season or referral tracker, and verify on-chain balance attribution without signing blind approvals`,
      estimated_cost_usd: '$0 (off-chain signature only)',
      time_commitment: '5-10 min setup + 5 min monthly audit',
    });
  }

  // Step 5: Snapshot hygiene & risk exit discipline
  steps.push({
    action: 'Snapshot Hygiene',
    description: `Keep your ${name} position funded through TGE or snapshot confirmation, avoid circular self-transfers, revoke unused ERC-20/SPL approvals monthly, and keep an exit buffer for ${primary} gas`,
    estimated_cost_usd: `${econ.txGasLabel} for final withdrawal/revoke`,
    time_commitment: '5 min weekly check until TGE',
  });

  return {
    farm_plan: steps,
    farm_steps: steps.map(formatStepLine),
  };
}

export interface RadarPayload {
  as_of: string;
  source_label: string;
  floor_usd: number;
  model_version: string;
  global_live_median_multiple: number;
  median_pre_token_age_days: number;
  params: typeof MODEL_PARAMS;
  universe: UniverseCounts;
  summary: {
    total_ranked_tvl_usd: number;
    total_implied_value_usd: number;
    watchlist_implied_value_usd: number;
    early_implied_value_usd: number;
    positive_7d_count: number;
    top_categories: Array<{ name: string; count: number; implied_value_usd: number }>;
    top_chains: Array<{ name: string; count: number; implied_value_usd: number }>;
  };
  category_benchmarks: CategoryBenchmark[];
  live_benchmarks: LiveTokenPeer[];
  rows: Array<
    RankedProtocol & {
      readiness_score: number;
      signal_tag: 'Hot Momentum' | 'Watchlist Anchor' | 'Battle-Tested' | 'Early Radar';
    }
  >;
}

function computeReadinessScore(row: RankedProtocol, floorUsd: number): {
  readiness_score: number;
  signal_tag: 'Hot Momentum' | 'Watchlist Anchor' | 'Battle-Tested' | 'Early Radar';
} {
  const tvlComponent = clamp((Math.log10(Math.max(row.tvl_usd, 1_000_000)) - 6.7) / 2.8, 0, 1) * 34;
  const ageComponent = clamp(row.age_days / 730, 0, 1) * 28;
  const momRaw = row.change_7d ?? 0;
  const momComponent = clamp((momRaw + 20) / 60, 0, 1) * 22;
  const chainComponent = clamp(Math.log2(Math.max(1, row.chains.length)) / 3, 0, 1) * 10;
  const wlBonus = row.on_watchlist ? 6 : 0;
  const readiness_score = Math.round(clamp(tvlComponent + ageComponent + momComponent + chainComponent + wlBonus, 1, 100));

  let signal_tag: 'Hot Momentum' | 'Watchlist Anchor' | 'Battle-Tested' | 'Early Radar';
  if ((row.change_7d ?? 0) >= 8) {
    signal_tag = 'Hot Momentum';
  } else if (row.on_watchlist && row.tvl_usd >= floorUsd * 4) {
    signal_tag = 'Watchlist Anchor';
  } else if (row.age_days >= 450) {
    signal_tag = 'Battle-Tested';
  } else {
    signal_tag = 'Early Radar';
  }
  return { readiness_score, signal_tag };
}

export function buildRadarDataset(snapshot: SnapshotInput): {
  boardRows: RankedProtocol[];
  payload: RadarPayload;
} {
  const watchlistSet = new Set<string>(snapshot.watchlist);
  const { globalMedian, byCategory, benchmarks, livePeers } = calibrateCategoryMultiples(snapshot.protocols);

  let liveTokenSeparated = 0;
  let excludedNonFarmable = 0;
  const candidates: Array<{ protocol: ProtocolRecord; cohort: RadarCohort; onWatchlist: boolean }> = [];

  for (const p of snapshot.protocols) {
    const onWatchlist = watchlistSet.has(p.slug);
    if (onWatchlist) {
      candidates.push({ protocol: p, cohort: 'watchlist', onWatchlist: true });
      continue;
    }
    if (hasRecordedToken(p)) {
      liveTokenSeparated += 1;
      continue;
    }
    if (isNonFarmableDerivative(p)) {
      excludedNonFarmable += 1;
      continue;
    }
    const cohort: RadarCohort = p.tvl_usd >= snapshot.floor_usd ? 'ecosystem' : 'early';
    candidates.push({ protocol: p, cohort, onWatchlist: false });
  }

  const knownAges: number[] = [];
  for (const c of candidates) {
    const d = daysBetweenUtc(c.protocol.listed_at, snapshot.as_of);
    if (d !== null) knownAges.push(d);
  }
  knownAges.sort((a, b) => a - b);
  const medianAgeDays = knownAges.length > 0 ? Math.round(medianOf(knownAges)) : 365;

  const scored: RankedProtocol[] = candidates.map(({ protocol, cohort, onWatchlist }) => {
    const catName = protocol.category ?? 'Other';
    const bench = byCategory.get(catName) ?? {
      category: catName,
      live_peer_count: 0,
      raw_median_multiple: null,
      shrunk_multiple: roundTo(clamp(globalMedian, MODEL_PARAMS.category_multiple_min, MODEL_PARAMS.category_multiple_max), 3),
    };
    const { impliedValueUsd, valuation } = computeImpliedValue(protocol, snapshot.as_of, medianAgeDays, bench);
    const { farm_plan, farm_steps } = buildFarmPlan(protocol, onWatchlist);

    return {
      rank: 0,
      slug: protocol.slug,
      name: protocol.name,
      category: catName,
      chains: [...protocol.chains],
      cohort,
      on_watchlist: onWatchlist,
      tvl_usd: protocol.tvl_usd,
      change_7d: protocol.change_7d,
      listed_at: protocol.listed_at,
      age_days: valuation.age_days,
      implied_value_usd: impliedValueUsd,
      valuation,
      farm_steps,
      farm_plan,
    };
  });

  scored.sort(
    (a, b) =>
      b.implied_value_usd - a.implied_value_usd ||
      b.tvl_usd - a.tvl_usd ||
      a.slug.localeCompare(b.slug),
  );

  for (let i = 0; i < scored.length; i += 1) {
    scored[i]!.rank = i + 1;
  }

  let totalTvl = 0;
  let totalImplied = 0;
  let wlImplied = 0;
  let earlyImplied = 0;
  let positive7d = 0;
  const catAgg = new Map<string, { count: number; implied_value_usd: number }>();
  const chainAgg = new Map<string, { count: number; implied_value_usd: number }>();

  const enrichedRows = scored.map((row) => {
    totalTvl += row.tvl_usd;
    totalImplied += row.implied_value_usd;
    if (row.on_watchlist) wlImplied += row.implied_value_usd;
    if (row.cohort === 'early') earlyImplied += row.implied_value_usd;
    if ((row.change_7d ?? 0) > 0) positive7d += 1;

    const cPrev = catAgg.get(row.category) ?? { count: 0, implied_value_usd: 0 };
    cPrev.count += 1;
    cPrev.implied_value_usd += row.implied_value_usd;
    catAgg.set(row.category, cPrev);

    for (const ch of row.chains) {
      const chPrev = chainAgg.get(ch) ?? { count: 0, implied_value_usd: 0 };
      chPrev.count += 1;
      chPrev.implied_value_usd += row.implied_value_usd;
      chainAgg.set(ch, chPrev);
    }

    const { readiness_score, signal_tag } = computeReadinessScore(row, snapshot.floor_usd);
    return { ...row, readiness_score, signal_tag };
  });

  const topCategories = [...catAgg.entries()]
    .map(([name, v]) => ({ name, count: v.count, implied_value_usd: v.implied_value_usd }))
    .sort((a, b) => b.implied_value_usd - a.implied_value_usd || a.name.localeCompare(b.name));

  const topChains = [...chainAgg.entries()]
    .map(([name, v]) => ({ name, count: v.count, implied_value_usd: v.implied_value_usd }))
    .sort((a, b) => b.count - a.count || b.implied_value_usd - a.implied_value_usd || a.name.localeCompare(b.name));

  const universe: UniverseCounts = {
    snapshot_total: snapshot.protocols.length,
    live_token_separated: liveTokenSeparated,
    live_with_mcap: livePeers.length,
    excluded_non_farmable: excludedNonFarmable,
    ranked_total: scored.length,
    watchlist_total: scored.filter((r) => r.on_watchlist).length,
    ecosystem_total: scored.filter((r) => r.cohort === 'ecosystem').length,
    early_total: scored.filter((r) => r.cohort === 'early').length,
  };

  // Strip URL scheme from source label so no http/https address appears in dashboard data.
  const sourceLabel = snapshot.source.replace(/https?:\/\/\S+/g, 'DefiLlama protocols API').replace(/\s+/g, ' ').trim();

  const payload: RadarPayload = {
    as_of: snapshot.as_of,
    source_label: sourceLabel,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_PARAMS.version,
    global_live_median_multiple: globalMedian,
    median_pre_token_age_days: medianAgeDays,
    params: MODEL_PARAMS,
    universe,
    summary: {
      total_ranked_tvl_usd: totalTvl,
      total_implied_value_usd: totalImplied,
      watchlist_implied_value_usd: wlImplied,
      early_implied_value_usd: earlyImplied,
      positive_7d_count: positive7d,
      top_categories: topCategories,
      top_chains: topChains,
    },
    category_benchmarks: benchmarks.filter((b) => b.live_peer_count > 0 || catAgg.has(b.category)),
    live_benchmarks: livePeers.slice(0, 30),
    rows: enrichedRows,
  };

  return { boardRows: scored, payload };
}

export function validateBoardContract(rows: RankedProtocol[], snapshot: SnapshotInput): string[] {
  const issues: string[] = [];
  if (rows.length < 100 || rows.length > 4000) {
    issues.push(`row count ${rows.length} outside [100, 4000]`);
  }
  const snapshotSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seenSlugs = new Set<string>();
  const seenRanks = new Set<number>();
  const distinctValues = new Set<number>();
  let prevValue = Infinity;

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    if (!snapshotSlugs.has(r.slug)) issues.push(`unknown slug: ${r.slug}`);
    if (seenSlugs.has(r.slug)) issues.push(`duplicate slug: ${r.slug}`);
    seenSlugs.add(r.slug);

    if (!Number.isInteger(r.rank) || r.rank !== i + 1 || seenRanks.has(r.rank)) {
      issues.push(`invalid rank at index ${i}: ${r.rank}`);
    }
    seenRanks.add(r.rank);

    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > MODEL_PARAMS.max_implied_value_usd) {
      issues.push(`invalid implied_value_usd for ${r.slug}: ${r.implied_value_usd}`);
    }
    if (r.implied_value_usd > prevValue) {
      issues.push(`implied_value_usd rises at rank ${r.rank} (${r.slug})`);
    }
    prevValue = r.implied_value_usd;
    distinctValues.add(r.implied_value_usd);

    if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      issues.push(`farm_steps count out of [3, 12] for ${r.slug}`);
    } else {
      for (let s = 0; s < r.farm_steps.length; s += 1) {
        const len = r.farm_steps[s]!.trim().length;
        if (len < 20 || len > 600) {
          issues.push(`farm_steps[${s}] length ${len} out of [20, 600] for ${r.slug}`);
        }
      }
    }
  }

  if (rows.length >= 2 && distinctValues.size < 2) {
    issues.push('all implied_value_usd values are equal');
  }

  for (const wlSlug of snapshot.watchlist) {
    if (!seenSlugs.has(wlSlug)) {
      issues.push(`missing watchlist slug: ${wlSlug}`);
    }
  }

  return issues;
}

export function serializeRadarScript(payload: RadarPayload): string {
  const json = JSON.stringify(payload).replace(/<\/script/gi, '<\\/script');
  return `window.RADAR_DATA = ${json};\n`;
}


