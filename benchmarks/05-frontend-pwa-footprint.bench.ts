/**
 * Benchmark 05: Production Frontend Bundle & PWA Service Worker Footprint
 * Inspects `client/dist/` assets (raw, gzip, brotli sizes), Workbox `sw.js`
 * precache manifest count/size, and verifies 0 `.mp4` precache bloat.
 *
 * Run standalone: npx tsx benchmarks/05-frontend-pwa-footprint.bench.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import {
  collectEnvironmentMeta,
  REPO_ROOT,
  round2,
  writeJsonProof,
} from './lib/stats.js';

interface AssetMetric {
  relativePath: string;
  extension: string;
  rawBytes: number;
  rawKiB: number;
  gzipBytes: number;
  gzipKiB: number;
  brotliBytes: number;
  brotliKiB: number;
}

function walkFiles(dir: string, baseDir: string = dir): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files.sort();
}

export async function runFrontendPwaFootprintBenchmark() {
  const distDir = path.join(REPO_ROOT, 'client', 'dist');
  if (!fs.existsSync(distDir)) {
    throw new Error(
      `client/dist/ not found at ${distDir}. Run "npm run build" before executing benchmark 05.`
    );
  }

  const allFiles = walkFiles(distDir);
  const assets: AssetMetric[] = allFiles.map((fullPath) => {
    const buf = fs.readFileSync(fullPath);
    const gz = gzipSync(buf, { level: 9 });
    const br = brotliCompressSync(buf, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    });
    const rel = path.relative(distDir, fullPath).replace(/\\/g, '/');
    return {
      relativePath: rel,
      extension: path.extname(rel).toLowerCase() || '(none)',
      rawBytes: buf.length,
      rawKiB: round2(buf.length / 1024),
      gzipBytes: gz.length,
      gzipKiB: round2(gz.length / 1024),
      brotliBytes: br.length,
      brotliKiB: round2(br.length / 1024),
    };
  });

  const mainJsAssets = assets.filter(
    (a) => a.relativePath.startsWith('assets/') && a.extension === '.js'
  );
  const cssAssets = assets.filter((a) => a.extension === '.css');
  const swAsset = assets.find((a) => a.relativePath === 'sw.js') ?? null;
  const manifestAsset = assets.find((a) => a.relativePath === 'manifest.webmanifest') ?? null;

  const totalRawBytes = assets.reduce((s, a) => s + a.rawBytes, 0);
  const totalGzipBytes = assets.reduce((s, a) => s + a.gzipBytes, 0);
  const totalBrotliBytes = assets.reduce((s, a) => s + a.brotliBytes, 0);

  const mainAppJs =
    mainJsAssets.find((a) => /^assets\/index-.*\.js$/.test(a.relativePath)) ?? mainJsAssets[0];
  const mainAppCss = cssAssets[0] ?? null;

  // Parse Workbox precache manifest embedded inside client/dist/sw.js
  // Workbox injectManifest emits [{"revision":...,"url":"..."},...]
  const swPath = path.join(distDir, 'sw.js');
  const swContent = fs.existsSync(swPath) ? fs.readFileSync(swPath, 'utf8') : '';
  const manifestArrayMatch = swContent.match(/\[\{"revision":[\s\S]*?\}\]/);
  let precacheManifestEntries: Array<{ url: string; revision: string | null }> = [];
  if (manifestArrayMatch) {
    try {
      precacheManifestEntries = JSON.parse(manifestArrayMatch[0]) as Array<{
        url: string;
        revision: string | null;
      }>;
    } catch {
      precacheManifestEntries = [];
    }
  }
  const precacheUrlMatches =
    precacheManifestEntries.length > 0
      ? precacheManifestEntries.map((e) => e.url)
      : [...swContent.matchAll(/"url"\s*:\s*"([^"]+)"/g)].map((m) => m[1]!);
  const uniquePrecacheUrls = [...new Set(precacheUrlMatches)];
  const mp4InPrecache = uniquePrecacheUrls.filter((u) => /\.mp4(\?|$)/i.test(u));
  const mp4AnywhereInSw = /\.mp4\b/i.test(swContent);

  let precachedRawBytes = 0;
  let precachedGzipBytes = 0;
  for (const url of uniquePrecacheUrls) {
    const cleanRel = url.replace(/^\/+/, '');
    const asset = assets.find((a) => a.relativePath === cleanRel);
    if (asset) {
      precachedRawBytes += asset.rawBytes;
      precachedGzipBytes += asset.gzipBytes;
    }
  }

  // Parse manifest.webmanifest
  const manifestPath = path.join(distDir, 'manifest.webmanifest');
  const manifestJson = fs.existsSync(manifestPath)
    ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        name?: string;
        short_name?: string;
        display?: string;
        icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
      })
    : null;

  const report = {
    benchmark: '05-frontend-pwa-footprint',
    environment: collectEnvironmentMeta(),
    summary: {
      totalDistFiles: assets.length,
      totalDistRawKiB: round2(totalRawBytes / 1024),
      totalDistGzipKiB: round2(totalGzipBytes / 1024),
      totalDistBrotliKiB: round2(totalBrotliBytes / 1024),
      mainBundleJs: mainAppJs
        ? {
            file: mainAppJs.relativePath,
            rawKiB: mainAppJs.rawKiB,
            gzipKiB: mainAppJs.gzipKiB,
            brotliKiB: mainAppJs.brotliKiB,
          }
        : null,
      mainBundleCss: mainAppCss
        ? {
            file: mainAppCss.relativePath,
            rawKiB: mainAppCss.rawKiB,
            gzipKiB: mainAppCss.gzipKiB,
            brotliKiB: mainAppCss.brotliKiB,
          }
        : null,
      initialCriticalTransferGzipKiB: round2(
        ((mainAppJs?.gzipBytes ?? 0) +
          (mainAppCss?.gzipBytes ?? 0) +
          (assets.find((a) => a.relativePath === 'index.html')?.gzipBytes ?? 0)) /
          1024
      ),
      serviceWorker: {
        file: swAsset?.relativePath ?? 'missing',
        rawKiB: swAsset?.rawKiB ?? 0,
        gzipKiB: swAsset?.gzipKiB ?? 0,
        precacheManifestEntriesCount: precacheUrlMatches.length,
        precacheUniqueAssetsCount: uniquePrecacheUrls.length,
        precachedAssetsRawKiB: round2(precachedRawBytes / 1024),
        precachedAssetsGzipKiB: round2(precachedGzipBytes / 1024),
        mp4PrecachedCount: mp4InPrecache.length,
        mp4ReferencedInSw: mp4AnywhereInSw,
        precachedUrls: uniquePrecacheUrls,
      },
      manifest: {
        present: Boolean(manifestAsset),
        rawBytes: manifestAsset?.rawBytes ?? 0,
        display: manifestJson?.display ?? null,
        iconCount: manifestJson?.icons?.length ?? 0,
        iconSizes: manifestJson?.icons?.map((i) => i.sizes) ?? [],
      },
    },
    assets,
  };

  const outPath = writeJsonProof('05-frontend-pwa-footprint.json', report);
  console.log(
    `[05-frontend-pwa] Done -> ${outPath}\n` +
      `  Main JS: ${report.summary.mainBundleJs?.rawKiB} KiB raw / ${report.summary.mainBundleJs?.gzipKiB} KiB gzip / ${report.summary.mainBundleJs?.brotliKiB} KiB brotli\n` +
      `  Main CSS: ${report.summary.mainBundleCss?.rawKiB} KiB raw / ${report.summary.mainBundleCss?.gzipKiB} KiB gzip\n` +
      `  SW precache: ${report.summary.serviceWorker.precacheManifestEntriesCount} manifest entries / ${report.summary.serviceWorker.precacheUniqueAssetsCount} unique assets (${report.summary.serviceWorker.precachedAssetsRawKiB} KiB raw / ${report.summary.serviceWorker.precachedAssetsGzipKiB} KiB gzip), mp4Precached=${report.summary.serviceWorker.mp4PrecachedCount}`
  );

  return report;
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  runFrontendPwaFootprintBenchmark().catch((err) => {
    console.error('[05-frontend-pwa] FAILED:', err);
    process.exit(1);
  });
}
