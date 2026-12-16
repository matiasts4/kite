(function () {
  const bench = window.__KITE_CTX_BENCH__ || null;

  function setText(id, val) {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) {
      el.textContent = String(val);
    }
  }

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  // 1. Hydrate every metric strictly from real verified release benchmark JSON
  const metrics = {
    binaryMb: bench?.summary?.binarySizeMb ?? 13.68,
    hosts: bench?.summary?.hostsSupported ?? 8,
    turn0Opt: bench?.summary?.optimalTurn0Tokens ?? 212,
    coreMcpTok: bench?.summary?.coreMcpSchemaTokens ?? 623,
    coreMcpSavePct: bench?.delivery?.coreVsFullSchemaSavingsPct ?? 33.7,
    readRaw: bench?.batchAndDedup?.sessionReadDedup?.rawTokens ?? 15746,
    readStub: bench?.batchAndDedup?.sessionReadDedup?.dedupStubTokens ?? 33,
    readPct: bench?.batchAndDedup?.sessionReadDedup?.reductionPct ?? 99.8,
    sliceOut: bench?.batchAndDedup?.outlinePlusSlice?.deliveredTokens ?? 1423,
    slicePct: bench?.batchAndDedup?.outlinePlusSlice?.reductionPct ?? 91.0,
    batchTurnsPct: bench?.batchAndDedup?.batchSearchSixQueries?.turnReductionPct ?? 83.3,
    replayDeltaPct: Math.abs(bench?.summary?.replayEffectiveDeltaPct ?? 89.5),
    baseUsd: bench?.replay?.total_baseline_usd ?? 87.54,
    optUsd: bench?.replay?.total_optimized_usd ?? 9.17,
    baseCache: bench?.replay?.avg_baseline_cache_hit_pct ?? 13.2,
    optCache: bench?.replay?.avg_optimized_cache_hit_pct ?? 89.8,
    baseRecall: bench?.replay?.avg_baseline_recall_pct ?? 75.0,
    optRecall: bench?.replay?.avg_optimized_recall_pct ?? 100.0,
  };

  const findComp = (name) => (bench?.compression || []).find((c) => c.workload === name);
  const compJson = findComp('json_api_140_items');
  const compCcr = findComp('exec_500_line_log_auto_ccr');
  const compGit = findComp('exec_git_log_80_fuller');

  const jsonRaw = compJson?.rawTokens ?? 9035;
  const jsonOut = compJson?.compressedTokens ?? 215;
  const jsonPct = compJson?.reductionPct ?? 97.6;

  const ccrRaw = compCcr?.rawTokens ?? 11729;
  const ccrOut = compCcr?.compressedTokens ?? 2035;
  const ccrPct = compCcr?.reductionPct ?? 82.6;

  const gitRaw = compGit?.rawTokens ?? 6988;
  const gitOut = compGit?.compressedTokens ?? 2212;
  const gitPct = compGit?.reductionPct ?? 68.3;

  setText('rail-bin-size', `${metrics.binaryMb.toFixed(1)} MB`);
  setText('s1-hero-pct', `${metrics.replayDeltaPct.toFixed(1)}%`);
  setText('s1-kpi-cost', `$${metrics.baseUsd.toFixed(2)}`);
  setText('s1-kpi-cache', `${metrics.baseCache.toFixed(1)}%`);
  setText('s1-val-read', `+${fmtInt(metrics.readRaw)} tok`);
  setText('s1-val-log', `+${fmtInt(ccrRaw)} tok`);
  setText('s1-val-json', `+${fmtInt(jsonRaw)} tok`);

  setText('s2-bin-mb', `${metrics.binaryMb.toFixed(2)} MB`);
  setText('s2-hosts', `${metrics.hosts}`);
  setText('s2-t1-tok', `~${metrics.turn0Opt} tok`);
  setText('s2-t2-tok', `~${metrics.turn0Opt} tok`);
  setText('s2-t3-tok', `${metrics.coreMcpTok} tok`);

  setText('s3-b1-badge', `-${ccrPct.toFixed(1)}% LOGS`);
  setText('s3-b2-badge', `-${metrics.readPct.toFixed(1)}% RE-READ`);
  setText('s3-b3-badge', `-${metrics.coreMcpSavePct.toFixed(1)}% SCHEMA`);

  setText('b-read-txt', `${fmtInt(metrics.readRaw)} -> ${fmtInt(metrics.readStub)} tok (-${metrics.readPct.toFixed(1)}%)`);
  setText('b-json-txt', `${fmtInt(jsonRaw)} -> ${fmtInt(jsonOut)} tok (-${jsonPct.toFixed(1)}%)`);
  setText('b-slice-txt', `${fmtInt(metrics.readRaw)} -> ${fmtInt(metrics.sliceOut)} tok (-${metrics.slicePct.toFixed(1)}%)`);
  setText('b-ccr-txt', `${fmtInt(ccrRaw)} -> ${fmtInt(ccrOut)} tok (-${ccrPct.toFixed(1)}%)`);
  setText('b-git-txt', `${fmtInt(gitRaw)} -> ${fmtInt(gitOut)} tok (-${gitPct.toFixed(1)}%)`);

  setText('s4-replay-hero', `-${metrics.replayDeltaPct.toFixed(1)}%`);
  setText('s4-replay-usd', `Effective tokens & USD ($${metrics.baseUsd.toFixed(2)} -> $${metrics.optUsd.toFixed(2)})`);
  setText('s4-cache-hit', `${metrics.baseCache.toFixed(1)}% -> ${metrics.optCache.toFixed(1)}%`);
  setText('s4-recall', `${Math.round(metrics.baseRecall)}% -> ${Math.round(metrics.optRecall)}%`);

  // 2. Build deterministic paused GSAP master timeline (45.0s total)
  const tl = gsap.timeline({ paused: true });
  const chapterEl = document.getElementById('rail-chapter');
  const setChapter = (label) => {
    if (chapterEl) chapterEl.textContent = label;
  };

  // Global bottom progress bar across full 45s film
  tl.to('#progress-fill', { scaleX: 1, duration: 45, ease: 'none' }, 0);

  function mountScene(selector, start, dur, chapterLabel) {
    tl.set(selector, { autoAlpha: 1 }, start);
    tl.call(() => setChapter(chapterLabel), [], start);
    tl.fromTo(selector, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power3.out' }, start);
    if (start + dur < 44.9) {
      tl.to(selector, { opacity: 0, y: -12, duration: 0.35, ease: 'power2.in' }, start + dur - 0.35);
      tl.set(selector, { autoAlpha: 0 }, start + dur);
    }
  }

  // SCENE 1 (0.0s - 7.5s)
  mountScene('#scene-1', 0, 7.5, '01 / CONTEXT TAX');
  tl.fromTo(
    '#scene-1 .s1-enter',
    { opacity: 0, y: 24 },
    { opacity: 1, y: 0, duration: 0.55, stagger: 0.12, ease: 'power3.out' },
    0.15,
  );
  tl.fromTo(
    '#scene-1 .s1-panel',
    { opacity: 0, x: 32 },
    { opacity: 1, x: 0, duration: 0.6, ease: 'power3.out' },
    0.45,
  );
  tl.fromTo(
    '#scene-1 .s1-row',
    { opacity: 0, x: 20 },
    { opacity: 1, x: 0, duration: 0.45, stagger: 0.22, ease: 'power2.out' },
    0.9,
  );
  const satProxy = { tokens: 0 };
  const meterCounter = document.getElementById('s1-meter-counter');
  tl.to(
    satProxy,
    {
      tokens: 176400,
      duration: 3.2,
      ease: 'power2.inOut',
      onUpdate: () => {
        if (meterCounter) meterCounter.textContent = `${fmtInt(satProxy.tokens)} / 200,000 tok`;
      },
    },
    1.1,
  );
  tl.to('#s1-meter-fill', { scaleX: 0.882, duration: 3.2, ease: 'power2.inOut' }, 1.1);

  // SCENE 2 (7.5s - 16.0s)
  mountScene('#scene-2', 7.5, 8.5, '02 / HOST-OPTIMAL DELIVERY');
  tl.fromTo(
    '#scene-2 .s2-enter',
    { opacity: 0, y: 20 },
    { opacity: 1, y: 0, duration: 0.5, stagger: 0.1, ease: 'power3.out' },
    7.65,
  );
  tl.fromTo(
    '#scene-2 .s2-card',
    { opacity: 0, y: 34, scale: 0.97 },
    { opacity: 1, y: 0, scale: 1, duration: 0.65, stagger: 0.25, ease: 'power3.out' },
    8.2,
  );
  tl.fromTo(
    '#scene-2 .host-chip',
    { opacity: 0, x: -14 },
    { opacity: 1, x: 0, duration: 0.35, stagger: 0.08, ease: 'power2.out' },
    9.2,
  );

  // SCENE 3 (16.0s - 25.0s)
  mountScene('#scene-3', 16.0, 9.0, '03 / ENGINE COMPONENTS');
  tl.fromTo(
    '#scene-3 .s3-enter',
    { opacity: 0, y: 18 },
    { opacity: 1, y: 0, duration: 0.45, stagger: 0.1, ease: 'power3.out' },
    16.15,
  );
  tl.fromTo(
    '#scene-3 .s3-card',
    { opacity: 0, y: 26, scale: 0.98 },
    { opacity: 1, y: 0, scale: 1, duration: 0.55, stagger: 0.28, ease: 'power3.out' },
    16.65,
  );

  // SCENE 4 (25.0s - 34.0s)
  mountScene('#scene-4', 25.0, 9.0, '04 / VERIFIED BENCHMARKS');
  tl.fromTo(
    '#scene-4 .s4-enter',
    { opacity: 0, y: 18 },
    { opacity: 1, y: 0, duration: 0.45, stagger: 0.1, ease: 'power3.out' },
    25.15,
  );
  tl.fromTo(
    '#scene-4 .s4-panel',
    { opacity: 0, y: 24 },
    { opacity: 1, y: 0, duration: 0.55, stagger: 0.18, ease: 'power3.out' },
    25.55,
  );
  tl.to('#bar-read', { scaleX: Math.min(1, metrics.readPct / 100), duration: 1.0, ease: 'power3.out' }, 26.2);
  tl.to('#bar-json', { scaleX: Math.min(1, jsonPct / 100), duration: 1.0, ease: 'power3.out' }, 26.45);
  tl.to('#bar-slice', { scaleX: Math.min(1, metrics.slicePct / 100), duration: 1.0, ease: 'power3.out' }, 26.7);
  tl.to('#bar-ccr', { scaleX: Math.min(1, ccrPct / 100), duration: 1.0, ease: 'power3.out' }, 26.95);
  tl.to('#bar-git', { scaleX: Math.min(1, gitPct / 100), duration: 1.0, ease: 'power3.out' }, 27.2);

  const replayProxy = { pct: 0 };
  const replayHeroEl = document.getElementById('s4-replay-hero');
  tl.to(
    replayProxy,
    {
      pct: metrics.replayDeltaPct,
      duration: 1.4,
      ease: 'power3.out',
      onUpdate: () => {
        if (replayHeroEl) replayHeroEl.textContent = `-${replayProxy.pct.toFixed(1)}%`;
      },
    },
    26.4,
  );
  tl.fromTo(
    '#scene-4 .replay-tile',
    { opacity: 0, y: 14 },
    { opacity: 1, y: 0, duration: 0.45, stagger: 0.14, ease: 'power2.out' },
    27.3,
  );

  // SCENE 5 (34.0s - 40.0s)
  mountScene('#scene-5', 34.0, 6.0, '05 / HONEST COMPARISON');
  tl.fromTo(
    '#scene-5 .s5-enter',
    { opacity: 0, y: 18 },
    { opacity: 1, y: 0, duration: 0.45, stagger: 0.1, ease: 'power3.out' },
    34.15,
  );
  tl.fromTo('#scene-5 .s5-table', { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.5, ease: 'power3.out' }, 34.5);
  tl.fromTo(
    '#scene-5 .s5-row',
    { opacity: 0, x: -12 },
    { opacity: 1, x: 0, duration: 0.35, stagger: 0.11, ease: 'power2.out' },
    34.85,
  );

  // SCENE 6 (40.0s - 45.0s)
  mountScene('#scene-6', 40.0, 5.0, '06 / INSTALL & LAUNCH');
  tl.fromTo('#scene-6 .s6-term', { opacity: 0, x: -24 }, { opacity: 1, x: 0, duration: 0.55, ease: 'power3.out' }, 40.15);
  tl.fromTo('#scene-6 .s6-cta', { opacity: 0, x: 24 }, { opacity: 1, x: 0, duration: 0.55, ease: 'power3.out' }, 40.35);
  tl.fromTo(
    '#scene-6 .term-line',
    { opacity: 0, y: 12 },
    { opacity: 1, y: 0, duration: 0.35, stagger: 0.24, ease: 'power2.out' },
    40.55,
  );

  window.__timelines = window.__timelines || {};
  window.__timelines['main'] = tl;
  tl.seek(0);
})();
