// Token Launch Radar entrypoint (Node 22, standard library only).
// Reads /input/snapshot.json (or --input), computes the empirical pre-token board,
// writes board.json + data.js, copies dashboard/ + screenshots/ into /output,
// and emits dossier.json last using the vendored makefun-board.ts builder.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRadarDataset,
  parseSnapshotInput,
  serializeRadarScript,
  validateBoardContract,
} from './lib/model.ts';
import { buildDossier, PLAIN_NAME } from './vendor/makefun-board.ts';

const REPO_ROOT = fileURLToPath(new URL('.', import.meta.url));

const GATE_CAPS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
} as const;

function readFlag(flagName: string, fallback: string): string {
  const longFlag = `--${flagName}`;
  const eqPrefix = `${longFlag}=`;
  for (let i = 2; i < process.argv.length; i += 1) {
    const token = process.argv[i]!;
    if (token === longFlag && i + 1 < process.argv.length) {
      return process.argv[i + 1]!;
    }
    if (token.startsWith(eqPrefix)) {
      return token.slice(eqPrefix.length);
    }
  }
  return fallback;
}

function hasFlag(flagName: string): boolean {
  return process.argv.includes(`--${flagName}`);
}

function resolveSnapshotPath(rawInput: string): string {
  const target = resolve(rawInput);
  if (existsSync(target) && lstatSync(target).isDirectory()) {
    return join(target, 'snapshot.json');
  }
  return target;
}

function copyTreeClean(sourceDir: string, destDir: string): string[] {
  if (!existsSync(sourceDir)) return [];
  mkdirSync(destDir, { recursive: true, mode: 0o755 });
  const copied: string[] = [];

  function walk(curSrc: string, curDst: string, relPrefix: string): void {
    const entries = readdirSync(curSrc).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      if (!PLAIN_NAME.test(name)) {
        throw new Error(`Invalid asset filename "${relPrefix}${name}"`);
      }
      const srcPath = join(curSrc, name);
      const dstPath = join(curDst, name);
      const st = lstatSync(srcPath);
      if (st.isDirectory()) {
        mkdirSync(dstPath, { recursive: true, mode: 0o755 });
        walk(srcPath, dstPath, `${relPrefix}${name}/`);
      } else if (st.isFile()) {
        const bytes = readFileSync(srcPath);
        writeFileSync(dstPath, bytes, { mode: 0o644 });
        copied.push(`${relPrefix}${name}`);
      }
    }
  }

  walk(sourceDir, destDir, '');
  return copied;
}

function main(): void {
  const inputArg = readFlag('input', process.env.MAKEFUN_INPUT_DIR ?? '/input');
  const outDir = resolve(readFlag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output'));
  const allowNoScreenshots = hasFlag('allow-missing-screenshots');

  const snapshotPath = resolveSnapshotPath(inputArg);
  if (!existsSync(snapshotPath)) {
    process.stderr.write(`token-radar: snapshot file not found at ${snapshotPath}\n`);
    process.exit(2);
  }

  const snapshot = parseSnapshotInput(readFileSync(snapshotPath, 'utf8'));
  const { boardRows, payload } = buildRadarDataset(snapshot);

  const contractIssues = validateBoardContract(boardRows, snapshot);
  if (contractIssues.length > 0) {
    process.stderr.write(`token-radar: board contract failed:\n- ${contractIssues.join('\n- ')}\n`);
    process.exit(1);
  }

  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true, mode: 0o755 });
  }

  const boardPayload = {
    as_of: snapshot.as_of,
    model_version: payload.model_version,
    rows: boardRows,
  };
  writeFileSync(join(outDir, 'board.json'), `${JSON.stringify(boardPayload)}\n`, { mode: 0o644 });
  writeFileSync(join(outDir, 'data.js'), serializeRadarScript(payload), { mode: 0o644 });

  const dashboardFiles = copyTreeClean(join(REPO_ROOT, 'dashboard'), join(outDir, 'dashboard'));
  const screenshotFiles = copyTreeClean(join(REPO_ROOT, 'screenshots'), join(outDir, 'screenshots'));

  if (!allowNoScreenshots) {
    if (screenshotFiles.length < 3 || screenshotFiles.length > GATE_CAPS.screenshots.max) {
      process.stderr.write(
        `token-radar: expected 3-4 screenshots in screenshots/, found ${screenshotFiles.length}\n`,
      );
      process.exit(1);
    }
    const dossierBytes = buildDossier(outDir, GATE_CAPS);
    writeFileSync(join(outDir, 'dossier.json'), dossierBytes, { mode: 0o644 });
  }

  process.stdout.write(
    `token-radar: ranked ${boardRows.length} pre-token protocols ` +
      `(${payload.universe.watchlist_total}/${snapshot.watchlist.length} watchlist, ` +
      `${payload.universe.early_total} early below-floor, ${payload.universe.ecosystem_total} ecosystem; ` +
      `${payload.universe.live_token_separated} live separated, ${payload.universe.excluded_non_farmable} derivatives excluded)\n` +
      `token-radar: wrote board.json, data.js, dashboard (${dashboardFiles.length} files), ` +
      `screenshots (${screenshotFiles.length} files)${allowNoScreenshots ? '' : ', dossier.json'}\n`,
  );
}

main();
