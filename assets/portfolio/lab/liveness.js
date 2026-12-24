/* liveness.js — scores a cursor trace in the browser. No server, no deps.
 *
 * Three independent layers, deliberately kept separate:
 *
 *   1. classifier   the exported GBM over 30 motor-control features.
 *                   Catches GENERATED movement.
 *   2. rules        geometry checks the classifier can't see, because the model
 *                   was trained on data where the click point *was* the target
 *                   (so endpoint features were held dark). Catches TELEPORTS.
 *   3. challenge    did this trace answer THIS round's button? Catches REPLAY.
 *
 * Feature extraction is a line-for-line port of features.py. The port is
 * verified against the Python implementation to ~1e-9; if you edit one, edit both.
 */
(function (root) {
"use strict";

const CANON_HZ = 100.0, EPS = 1e-9;

const FEATURE_NAMES = [
  "n_points_per_sec","moved_frac","still_frac",
  "vel_peak_ratio","vel_cv","vel_skew","vel_kurt","time_to_peak_frac",
  "n_submovements","submove_rate","post_peak_energy",
  "path_efficiency","curvature_mean","curvature_std","direction_changes",
  "overshoot_ratio","two_thirds_r",
  "sdn_corr","jerk_norm","tremor_ratio","accel_cv",
  "reaction_time","pause_count","pause_frac","dt_cv","dt_quantised",
  "end_offset_norm","end_exact_centre","approach_angle_err","final_speed"
];

/* ---------------- numpy shims ---------------- */
const mean = a => a.length ? a.reduce((s,v)=>s+v,0)/a.length : 0;
const std  = a => { if(a.length<2) return 0; const m=mean(a);
                    return Math.sqrt(a.reduce((s,v)=>s+(v-m)*(v-m),0)/a.length); };
const sum  = a => a.reduce((s,v)=>s+v,0);
const maxOf= a => a.length ? a.reduce((s,v)=>v>s?v:s,-Infinity) : 0;
const safe = (v,d=0) => (Number.isFinite(v) ? v : d);
const diff = a => { const o=new Array(Math.max(0,a.length-1));
                    for(let i=1;i<a.length;i++) o[i-1]=a[i]-a[i-1]; return o; };

function gradient(a){                       // np.gradient: central inside, one-sided at ends
  const n=a.length, o=new Array(n);
  if(n===1){ o[0]=0; return o; }
  o[0]=a[1]-a[0]; o[n-1]=a[n-1]-a[n-2];
  for(let i=1;i<n-1;i++) o[i]=(a[i+1]-a[i-1])/2;
  return o;
}
function unwrap(a){
  const o=a.slice();
  for(let i=1;i<o.length;i++){
    let d=o[i]-o[i-1];
    while(d> Math.PI){ o[i]-=2*Math.PI; d=o[i]-o[i-1]; }
    while(d<-Math.PI){ o[i]+=2*Math.PI; d=o[i]-o[i-1]; }
  }
  return o;
}
function movavg(a,k){                       // np.convolve(a, ones(k)/k, 'same')
  const n=a.length, o=new Array(n), half=Math.floor(k/2);
  for(let i=0;i<n;i++){
    let s=0;
    for(let j=0;j<k;j++){ const idx=i-half+j; s += (idx>=0&&idx<n)?a[idx]:0; }
    o[i]=s/k;
  }
  return o;
}
function corr(a,b){
  const n=Math.min(a.length,b.length); if(n<3) return 0;
  const A=a.slice(0,n), B=b.slice(0,n), ma=mean(A), mb=mean(B);
  let num=0, da=0, db=0;
  for(let i=0;i<n;i++){ const x=A[i]-ma, y=B[i]-mb; num+=x*y; da+=x*x; db+=y*y; }
  return (da<=0||db<=0) ? 0 : num/Math.sqrt(da*db);
}
function interp(xNew, xp, fp){              // np.interp, xp ascending
  const o=new Array(xNew.length); let j=0;
  for(let i=0;i<xNew.length;i++){
    const x=xNew[i];
    if(x<=xp[0]){ o[i]=fp[0]; continue; }
    if(x>=xp[xp.length-1]){ o[i]=fp[fp.length-1]; continue; }
    while(j<xp.length-2 && xp[j+1]<x) j++;
    while(j>0 && xp[j]>x) j--;
    const t=(x-xp[j])/((xp[j+1]-xp[j])||1);
    o[i]=fp[j]+t*(fp[j+1]-fp[j]);
  }
  return o;
}
function bandPower(sig, sr, lo, hi){        // |rfft|^2 summed over a band (direct DFT)
  const n=sig.length, m=mean(sig), df=sr/n;
  const kLo=Math.max(1,Math.ceil(lo/df)), kHi=Math.min(Math.floor(n/2), Math.floor(hi/df));
  let p=0;
  for(let k=kLo;k<=kHi;k++){
    let re=0, im=0;
    for(let t=0;t<n;t++){ const a=-2*Math.PI*k*t/n, v=sig[t]-m;
                          re+=v*Math.cos(a); im+=v*Math.sin(a); }
    p+=re*re+im*im;
  }
  return p;
}

/* ---------------- feature extraction ---------------- */
function extract(tr){
  const F={}; FEATURE_NAMES.forEach(k=>F[k]=0);
  const tRaw=tr.t, xRaw=tr.x, yRaw=tr.y, nRaw=tRaw.length;
  const durMs = nRaw>1 ? tRaw[nRaw-1]-tRaw[0] : 0;

  if(nRaw<3 || durMs<=0){
    F.n_points_per_sec = durMs ? Math.min(nRaw/Math.max(durMs/1000,1e-3),30) : 0;
    F.end_exact_centre = 1;
    return FEATURE_NAMES.map(k=>F[k]);
  }

  // resample to CANON_HZ so step-size thresholds don't encode the polling rate
  // np.arange(t0, t1 + step/2, step) -- computed by index, not by accumulating,
  // or float drift makes the JS grid diverge from the Python one.
  const step_ms = 1000/CANON_HZ;
  const nGrid = Math.ceil((tRaw[nRaw-1]-tRaw[0]+step_ms*0.5)/step_ms);
  let grid=new Array(nGrid);
  for(let i=0;i<nGrid;i++) grid[i]=tRaw[0]+i*step_ms;
  if(grid.length<4){ grid=[]; for(let i=0;i<4;i++) grid.push(tRaw[0]+(tRaw[nRaw-1]-tRaw[0])*i/3); }
  const t=grid, x=interp(grid,tRaw,xRaw), y=interp(grid,tRaw,yRaw), n=t.length;

  const durS=durMs/1000;
  let dt=diff(t); const pos=dt.filter(v=>v>0);
  const medPos = pos.length ? median(pos) : 8;
  dt=dt.map(v=>v<=0?medPos:v);

  const dx=diff(x), dy=diff(y);
  const stp=dx.map((v,i)=>Math.hypot(v,dy[i]));
  const v=stp.map((s,i)=>Math.min(s/dt[i]*1000, 5e5));
  const a=[]; for(let i=1;i<v.length;i++) a.push((v[i]-v[i-1])/Math.max(dt[i],EPS)*1000);
  const j=[]; for(let i=1;i<a.length;i++) j.push((a[i]-a[i-1])/Math.max(dt[i+1],EPS)*1000);

  const total=sum(stp), net=Math.hypot(x[n-1]-x[0], y[n-1]-y[0]);

  /* A */
  F.n_points_per_sec = Math.min(nRaw/Math.max(durS,EPS), 30);
  F.moved_frac = stp.filter(s=>s>0.5).length/stp.length;
  F.still_frac = stp.filter(s=>s<0.05).length/stp.length;

  /* B */
  const vmax=maxOf(v), vmean=mean(v), vsd=std(v);
  F.vel_peak_ratio=safe(vmax/(vmean+EPS));
  F.vel_cv=safe(vsd/(vmean+EPS));
  if(vsd>EPS){
    const z=v.map(q=>(q-vmean)/vsd);
    F.vel_skew=safe(mean(z.map(q=>q**3)));
    F.vel_kurt=safe(mean(z.map(q=>q**4))-3);
  }
  let iPeak=0; for(let i=1;i<v.length;i++) if(v[i]>v[iPeak]) iPeak=i;
  F.time_to_peak_frac=safe(t[iPeak]/(t[n-1]+EPS));

  /* C */
  if(v.length>=5){
    let k=Math.max(3, Math.floor(v.length/25)); k=k|1;
    const vs=movavg(v,k), thr=0.12*(maxOf(vs)+EPS);
    let peaks=0;
    for(let i=1;i<vs.length-1;i++) if(vs[i]>vs[i-1] && vs[i]>=vs[i+1] && vs[i]>thr) peaks++;
    F.n_submovements=peaks;
    F.submove_rate=peaks/Math.max(durS,EPS);
    let pk=0; for(let i=1;i<vs.length;i++) if(vs[i]>vs[pk]) pk=i;
    F.post_peak_energy=safe(sum(vs.slice(pk))/(sum(vs)+EPS));
  }

  /* D */
  F.path_efficiency=safe(net/(total+EPS));
  const ang=unwrap(dx.map((q,i)=>Math.atan2(dy[i],q)));
  const dang=diff(ang);
  if(dang.length){
    F.curvature_mean=safe(mean(dang.map(Math.abs)));
    F.curvature_std=safe(std(dang));
    F.direction_changes=dang.filter(q=>Math.abs(q)>0.35).length/Math.max(durS,EPS);
  }
  if(net>1){
    const ux=(x[n-1]-x[0])/net, uy=(y[n-1]-y[0])/net;
    let pmax=-Infinity;
    for(let i=0;i<n;i++){ const p=(x[i]-x[0])*ux+(y[i]-y[0])*uy; if(p>pmax) pmax=p; }
    F.overshoot_ratio=safe(Math.max(0,pmax-net)/net);
  }
  if(dang.length>8){
    const lv=[], lc=[];
    for(let i=0;i<dang.length;i++){
      const c=Math.abs(dang[i])/Math.max(stp[i+1],EPS), s=v[i+1];
      if(c>EPS && s>EPS){ lv.push(Math.log(s)); lc.push(Math.log(c)); }
    }
    if(lv.length>8) F.two_thirds_r=safe(corr(lv,lc));
  }

  /* E */
  if(v.length>10){
    const head=unwrap(dx.map((q,i)=>Math.atan2(dy[i]/Math.max(stp[i],EPS), q/Math.max(stp[i],EPS))));
    const wob=diff(head).map(Math.abs);
    const w=Math.min(wob.length, v.length-1);
    if(w>8) F.sdn_corr=safe(corr(v.slice(1,w+1), wob.slice(0,w)));
  }
  F.jerk_norm=safe(Math.log1p(mean(j.map(Math.abs))));
  F.accel_cv=safe(std(a)/(mean(a.map(Math.abs))+EPS));
  if(n>=32){
    const sr=1000/median(dt);
    if(Number.isFinite(sr) && sr>30){
      const base=interp(t,[t[0],t[n-1]],[y[0],y[n-1]]);
      let sig=y.map((q,i)=>q-base[i]); const sm=mean(sig);
      sig=sig.map(q=>Math.max(-1e6,Math.min(1e6,q-sm)));
      const hi=bandPower(sig,sr,8,14), lo=bandPower(sig,sr,0.5,8);
      F.tremor_ratio=safe(hi/(lo+EPS));
    }
  }

  /* F — raw timestamps: here the hardware footprint is the signal */
  let firstMove=-1;
  for(let i=0;i<stp.length;i++) if(stp[i]>0.5){ firstMove=i; break; }
  F.reaction_time=safe(firstMove>=0 ? t[firstMove] : t[n-1]);
  const pause=stp.map(s=>s<0.3);
  let pc=0; for(let i=1;i<pause.length;i++) if(pause[i]&&!pause[i-1]) pc++;
  F.pause_count=pc/Math.max(durS,EPS);
  F.pause_frac=pause.filter(Boolean).length/pause.length;

  const dtRaw=diff(tRaw).filter(q=>q>0);
  if(dtRaw.length>2){
    F.dt_cv=safe(std(dtRaw)/(mean(dtRaw)+EPS));
    const g=median(dtRaw);
    if(g>EPS){
      const r=dtRaw.map(q=>Math.abs(q/g-Math.round(q/g)));
      F.dt_quantised=safe(1-2*mean(r));
    }
  }

  /* G — only when a target is supplied INDEPENDENTLY of the click point.
     The model was trained with these dark; see README. */
  if(tr.target){
    const [cx,cy,w,h]=tr.target;
    const ox=(x[n-1]-cx)/(w/2+EPS), oy=(y[n-1]-cy)/(h/2+EPS);
    F.end_offset_norm=safe(Math.hypot(ox,oy));
    F.end_exact_centre=Math.hypot(x[n-1]-cx,y[n-1]-cy)<0.51?1:0;
    if(net>1){
      const ideal=Math.atan2(cy-y[0],cx-x[0]);
      const k=Math.min(6,n);
      const actual=Math.atan2(y[n-1]-y[n-k],x[n-1]-x[n-k]);
      F.approach_angle_err=safe(Math.abs(Math.atan2(Math.sin(actual-ideal),Math.cos(actual-ideal))));
    }
  }
  F.final_speed=safe(Math.log1p(v[v.length-1]));

  return FEATURE_NAMES.map(k=>safe(F[k]));
}
function median(arr){
  const s=arr.slice().sort((p,q)=>p-q), m=s.length>>1;
  return s.length%2 ? s[m] : (s[m-1]+s[m])/2;
}

/* ---------------- model ---------------- */
function predict(model, feats){
  let s=model.baseline;
  for(const tree of model.trees){
    let i=0;
    while(tree[i].v===undefined){
      const nd=tree[i], x=feats[nd.f];
      i = (!Number.isFinite(x)) ? (nd.m?nd.l:nd.r) : (x<=nd.t ? nd.l : nd.r);
    }
    s+=tree[i].v;
  }
  return 1/(1+Math.exp(-s));
}

/* ---------------- the three layers ---------------- */
function assess(trace, model, challenge, opts){
  opts = opts || {};
  const MIN_POINTS = opts.minPoints ?? 8;
  const CENTRE_PX  = opts.centrePx  ?? 1.0;

  // layer 1 — classifier. target held dark to match training.
  const feats = extract({ t: trace.t, x: trace.x, y: trace.y, target: null });
  const liveness = trace.t.length >= 3 ? predict(model, feats) : 0;

  // layer 2 — geometry rules the classifier can't see
  const n = trace.t.length;
  const offCentre = Math.hypot(trace.click.x - trace.target.cx,
                               trace.click.y - trace.target.cy);
  const rules = {
    hasApproach: { pass: n >= MIN_POINTS, detail: `${n} movement points` },
    notPixelPerfect: { pass: offCentre > CENTRE_PX,
                       detail: `${offCentre.toFixed(1)}px from centre` }
  };

  // layer 3 — challenge freshness
  let fresh = { pass: true, detail: "n/a" };
  if (challenge) {
    const sameNonce = trace.nonce === challenge.nonce;
    // Land INSIDE this round's button rect. An earlier version allowed anything
    // within max(w,h) of the centre -- a ~170px radius inside a ~112px-tall
    // zone, which almost every point satisfies. Replays passed ~100% of the time.
    const dx = Math.abs(trace.click.x - trace.target.cx);
    const dy = Math.abs(trace.click.y - trace.target.cy);
    const onTarget = dx <= trace.target.w / 2 && dy <= trace.target.h / 2;

    // An earlier version also required the final approach vector to point at the
    // target. It was removed: near the button a human's last samples are
    // corrective micro-movements pointing in almost any direction, so the check
    // rejected real people -- and a replay that lands inside the button by luck
    // passes it anyway, since its endpoint IS the target. It cost accuracy and
    // bought nothing. The residual replay-by-luck rate is handled by geometry
    // (button area vs challenge area), and is documented rather than hidden.
    const ok = sameNonce && onTarget;
    fresh = { pass: ok,
              detail: !sameNonce ? "stale nonce"
                    : !onTarget  ? "landed off this round's button"
                    : "answered this round" };
  }

  // One verdict per failing layer, so the reason shown to the user matches the
  // check that actually fired. Order matters: freshness first (a replay is a
  // replay regardless of how human it looks), then geometry, then the model.
  const passClassifier = liveness >= model.threshold;
  const verdict = !fresh.pass                 ? "reject_replay"
                : !rules.hasApproach.pass     ? "reject_agent"
                : !rules.notPixelPerfect.pass ? "reject_centre"
                : passClassifier              ? "approve"
                : (liveness >= model.threshold * 0.35) ? "rechallenge"
                : "reject_synthetic";

  return { liveness, threshold: model.threshold, features: feats,
           featureNames: FEATURE_NAMES, rules, fresh, verdict };
}

root.Liveness = { FEATURE_NAMES, extract, predict, assess, CANON_HZ };
})(typeof window !== "undefined" ? window : globalThis);

if (typeof module !== "undefined") module.exports = globalThis.Liveness;
