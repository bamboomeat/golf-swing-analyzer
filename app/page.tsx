"use client"; 
import React, { useState, useRef, useCallback } from "react";

// ── Design tokens ──────────────────────────────────────────────
const C = {
  turf: "#1E3A2F",
  green: "#3F7A5A",
  lime: "#A8D08D",
  paper: "#F5F2E9",
  clay: "#C8663A",
  flag: "#B5342C",
  ink: "#16211C",
  mute: "#6E7A6E",
};

const ASPECTS = [
  { key: "address", label: "アドレス・姿勢", jp: "セットアップ" },
  { key: "top", label: "トップの形・肩の回転", jp: "バックスイング" },
  { key: "plane", label: "スイングプレーン・軌道", jp: "ダウン〜インパクト" },
  { key: "tempo", label: "テンポ・リズム", jp: "全体の流れ" },
];

const SYSTEM_PROMPT = `あなたはプロのゴルフインストラクターです。素人のスイング連続フレーム画像（時系列順）を見て診断します。
必ず以下のJSONだけを出力してください。前置き・マークダウン・コードフェンスは一切禁止。

{
  "overall": "全体所見を2〜3文で。良い点と最優先の課題に触れる",
  "score": 1から100の整数,
  "aspects": [
    {
      "key": "address" | "top" | "plane" | "tempo",
      "status": "good" | "warning" | "issue",
      "problem": "観察された問題点を具体的に1〜2文",
      "advice": "自宅や練習場でできる改善ドリルを1〜2文"
    }
  ],
  "drill": "今日から取り組むべき最優先ドリルを1つ、手順つきで"
}

aspectsは必ずaddress, top, plane, tempoの4つすべてを含めること。
画像が不鮮明でスイングが判別できない場合は、statusを"warning"にし、problemに「判別困難」と記載。`;

function StatusDot({ status }) {
  const map = { good: C.green, warning: C.clay, issue: C.flag };
  const label = { good: "良好", warning: "要注意", issue: "要改善" }[status] || "—";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span style={{ width: 9, height: 9, borderRadius: "50%", background: map[status] || C.mute, boxShadow: `0 0 0 3px ${(map[status] || C.mute)}22` }} />
      <span style={{ fontSize: 12, fontWeight: 700, color: map[status] || C.mute, letterSpacing: ".04em" }}>{label}</span>
    </span>
  );
}

export default function GolfSwingAnalyzer() {
  const [videoUrl, setVideoUrl] = useState(null);
  const [frames, setFrames] = useState([]);
  const [status, setStatus] = useState("idle"); // idle | ready | extracting | analyzing | done | error
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [note, setNote] = useState("");
  const videoRef = useRef(null);
  const fileInputRef = useRef(null);

  const reset = () => {
    setVideoUrl(null); setFrames([]); setStatus("idle");
    setProgress(0); setResult(null); setError(null); setNote("");
  };

  // Seek helper that resolves once the frame at time t is actually ready.
  const seekTo = (video, t) =>
    new Promise((res, rej) => {
      let done = false;
      const finish = () => { if (!done) { done = true; cleanup(); res(); } };
      const cleanup = () => {
        video.removeEventListener("seeked", finish);
        video.removeEventListener("timeupdate", finish);
      };
      video.addEventListener("seeked", finish);
      video.addEventListener("timeupdate", finish); // iOS sometimes fires this instead
      try { video.currentTime = t; } catch (e) { rej(e); }
      setTimeout(() => { if (!done) { done = true; cleanup(); res(); } }, 3000); // don't hang
    });

  // Extract frames from the ON-SCREEN <video> element (iOS-friendly).
  const runExtraction = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    setStatus("extracting");
    setError(null);
    setResult(null);
    setProgress(0);

    try {
      // Make sure metadata is loaded and playback has been "primed".
      if (!isFinite(video.duration) || video.duration === 0) {
        // Nudge iOS to decode by playing a hair, then pausing.
        try { await video.play(); video.pause(); } catch (e) {}
      }
      const duration = video.duration;
      if (!isFinite(duration) || duration === 0) {
        throw new Error("動画の長さを取得できませんでした。別の動画でお試しください。");
      }

      const COUNT = duration > 12 ? 12 : 8;
      const START = duration > 12 ? 0.25 : 0.0;
      const END = 0.97;

      const canvas = document.createElement("canvas");
      const maxW = 640;
      const vw = video.videoWidth || 720;
      const vh = video.videoHeight || 1280;
      const scale = Math.min(1, maxW / vw);
      canvas.width = Math.round(vw * scale);
      canvas.height = Math.round(vh * scale);
      const ctx = canvas.getContext("2d");

      const grabbed = [];
      for (let i = 0; i < COUNT; i++) {
        const frac = START + ((END - START) * (i + 0.5)) / COUNT;
        await seekTo(video, Math.min(duration * frac, duration - 0.05));
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
        // Detect all-black / empty frames (iOS decode not ready)
        grabbed.push(dataUrl);
        setProgress(Math.round(((i + 1) / COUNT) * 100));
      }

      // Sanity check: did we actually capture image data?
      const looksEmpty = grabbed.every((d) => d.length < 2000);
      if (looksEmpty) {
        throw new Error("フレームを取得できませんでした。お手数ですが、下のプレビューで動画を一度再生してから、もう一度「診断する」を押してください。");
      }

      setFrames(grabbed);
      await analyze(grabbed);
    } catch (e) {
      setError(e.message || "処理中にエラーが発生しました。");
      setStatus("error");
    }
  }, []);

  const analyze = useCallback(async (grabbed) => {
    setStatus("analyzing");
    try {
      const content = [
        { type: "text", text: "以下はゴルフスイングの連続フレーム（時系列順、最初=アドレス付近、最後=フォロー付近）です。診断してJSONで返してください。" },
        ...grabbed.map((d) => ({
          type: "image",
          source: { type: "base64", media_type: "image/jpeg", data: d.split(",")[1] },
        })),
      ];

      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 1000,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content }],
        }),
      });

      const data = await response.json();
      const text = data.content.filter((b) => b.type === "text").map((b) => b.text).join("").replace(/\`\`\`json|\`\`\`/g, "").trim();
      const parsed = JSON.parse(text);
      const byKey = Object.fromEntries((parsed.aspects || []).map((a) => [a.key, a]));
      parsed.aspects = ASPECTS.map((a) => byKey[a.key] || {
        key: a.key, status: "warning",
        problem: "この観点は判別できませんでした。",
        advice: "正面または飛球線後方から、全身が入るように撮り直すと精度が上がります。",
      });
      setResult(parsed);
      setStatus("done");
    } catch (e) {
      setError("解析に失敗しました。もう一度お試しください。");
      setStatus("error");
    }
  }, []);

  // Just load the video into the on-screen player. Extraction is a separate tap.
  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      setError("動画ファイルを選んでください。"); setStatus("error"); return;
    }
    reset();
    const url = URL.createObjectURL(file);
    setVideoUrl(url);
    setStatus("ready");
    setNote("プレビューが再生できることを確認してから「診断する」を押してください。");
  };

  const busy = status === "extracting" || status === "analyzing";

  return (
    <div style={{ minHeight: "100vh", background: C.paper, color: C.ink, fontFamily: "'Hiragino Kaku Gothic ProN', 'Noto Sans JP', system-ui, sans-serif" }}>
      <style>{`
        @keyframes sweep { 0%{transform:translateX(-100%)} 100%{transform:translateX(400%)} }
        @keyframes fadeup { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:none} }
        * { box-sizing: border-box; }
        @media (prefers-reduced-motion: reduce){ *{animation:none!important} }
      `}</style>

      <header style={{ background: C.turf, color: C.paper, padding: "22px 20px 18px" }}>
        <div style={{ maxWidth: 560, margin: "0 auto" }}>
          <div style={{ fontSize: 11, letterSpacing: ".28em", color: C.lime, fontWeight: 700 }}>SWING CHECK</div>
          <h1 style={{ margin: "6px 0 4px", fontSize: 25, fontWeight: 800, lineHeight: 1.2 }}>スイング診断</h1>
          <p style={{ margin: 0, fontSize: 13, color: "#CBD9C7" }}>動画をアップ → プレビュー確認 → 診断。4つの観点でAIが問題点と改善策を返します。</p>
        </div>
      </header>

      <main style={{ maxWidth: 560, margin: "0 auto", padding: "20px 16px 60px" }}>
        {!videoUrl && (
          <div
            onClick={() => fileInputRef.current?.click()}
            role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click(); }}
            style={{ border: `2px dashed ${C.green}`, borderRadius: 16, background: "#fff", padding: "38px 20px", textAlign: "center", cursor: "pointer" }}
          >
            <div style={{ fontSize: 40, marginBottom: 8 }}>🏌️</div>
            <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 4 }}>動画を選ぶ</div>
            <div style={{ fontSize: 12.5, color: C.mute, lineHeight: 1.6 }}>飛球線後方 or 正面から、全身が映る動画が最適です</div>
            <input ref={fileInputRef} type="file" accept="video/*" onChange={onFile} style={{ display: "none" }} />
          </div>
        )}

        {videoUrl && (
          <div style={{ borderRadius: 16, overflow: "hidden", background: "#000", boxShadow: "0 4px 20px rgba(0,0,0,.15)" }}>
            <video
              ref={videoRef}
              src={videoUrl}
              controls
              playsInline
              muted
              preload="auto"
              crossOrigin="anonymous"
              style={{ width: "100%", display: "block" }}
            />
          </div>
        )}

        {status === "ready" && (
          <div style={{ marginTop: 14, animation: "fadeup .3s" }}>
            {note && <p style={{ fontSize: 12.5, color: C.mute, lineHeight: 1.6, margin: "0 0 10px" }}>{note}</p>}
            <button onClick={runExtraction} style={{ ...btn(C.green), width: "100%", fontSize: 15 }}>この動画を診断する</button>
            <button onClick={reset} style={{ ...btn("transparent"), width: "100%", color: C.mute, marginTop: 6 }}>別の動画を選ぶ</button>
          </div>
        )}

        {busy && (
          <div style={{ marginTop: 18, animation: "fadeup .3s" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: C.turf, marginBottom: 8 }}>
              {status === "extracting" ? `フレームを抽出中… ${progress}%` : "AIが診断中…"}
            </div>
            <div style={{ height: 8, borderRadius: 99, background: "#E4E0D2", overflow: "hidden", position: "relative" }}>
              {status === "extracting"
                ? <div style={{ height: "100%", width: `${progress}%`, background: C.green, transition: "width .2s" }} />
                : <div style={{ height: "100%", width: "40%", background: C.clay, position: "absolute", animation: "sweep 1.1s infinite ease-in-out" }} />}
            </div>
          </div>
        )}

        {status === "error" && (
          <div style={{ marginTop: 18, background: "#fff", border: `1px solid ${C.flag}`, borderRadius: 12, padding: "14px 16px" }}>
            <div style={{ fontWeight: 800, color: C.flag, marginBottom: 4, fontSize: 14 }}>診断できませんでした</div>
            <div style={{ fontSize: 13, color: C.ink, lineHeight: 1.6 }}>{error}</div>
            <div style={{ display: "flex", gap: 8 }}>
              {videoUrl && <button onClick={runExtraction} style={btn(C.green)}>再試行</button>}
              <button onClick={reset} style={btn(C.turf)}>別の動画</button>
            </div>
          </div>
        )}

        {status === "done" && result && (
          <div style={{ marginTop: 20, animation: "fadeup .4s" }}>
            <div style={{ background: C.turf, color: C.paper, borderRadius: 16, padding: "18px", display: "flex", gap: 16, alignItems: "center" }}>
              <div style={{ textAlign: "center", flexShrink: 0 }}>
                <div style={{ fontSize: 42, fontWeight: 800, lineHeight: 1, color: C.lime }}>{result.score ?? "–"}</div>
                <div style={{ fontSize: 10, letterSpacing: ".2em", color: "#CBD9C7", marginTop: 2 }}>SCORE</div>
              </div>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.7, color: "#EFEDE2" }}>{result.overall}</p>
            </div>

            {frames.length > 0 && (
              <div style={{ display: "flex", gap: 6, overflowX: "auto", marginTop: 14, paddingBottom: 4 }}>
                {frames.map((f, i) => (
                  <img key={i} src={f} alt={`frame ${i + 1}`} style={{ height: 62, borderRadius: 6, flexShrink: 0, border: "1px solid #ddd" }} />
                ))}
              </div>
            )}

            <div style={{ marginTop: 16, display: "grid", gap: 12 }}>
              {result.aspects.map((a) => {
                const meta = ASPECTS.find((x) => x.key === a.key) || {};
                return (
                  <div key={a.key} style={{ background: "#fff", borderRadius: 14, padding: "14px 16px", borderLeft: `4px solid ${a.status === "good" ? C.green : a.status === "issue" ? C.flag : C.clay}` }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 14.5 }}>{meta.label}</div>
                        <div style={{ fontSize: 10.5, color: C.mute, letterSpacing: ".08em" }}>{meta.jp}</div>
                      </div>
                      <StatusDot status={a.status} />
                    </div>
                    <p style={{ margin: "0 0 8px", fontSize: 13, lineHeight: 1.65 }}>
                      <span style={{ fontWeight: 700, color: C.flag }}>課題 </span>{a.problem}
                    </p>
                    <p style={{ margin: 0, fontSize: 13, lineHeight: 1.65, color: C.turf }}>
                      <span style={{ fontWeight: 700 }}>改善 </span>{a.advice}
                    </p>
                  </div>
                );
              })}
            </div>

            {result.drill && (
              <div style={{ marginTop: 16, background: C.lime + "44", border: `1px solid ${C.green}`, borderRadius: 14, padding: "14px 16px" }}>
                <div style={{ fontWeight: 800, fontSize: 13, color: C.turf, letterSpacing: ".05em", marginBottom: 6 }}>🎯 今日の最優先ドリル</div>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7 }}>{result.drill}</p>
              </div>
            )}

            <button onClick={reset} style={{ ...btn(C.turf), width: "100%", marginTop: 18 }}>別の動画を診断する</button>
          </div>
        )}

        <p style={{ fontSize: 11, color: C.mute, textAlign: "center", marginTop: 28, lineHeight: 1.6 }}>
          AIによる簡易診断です。動画は端末内で処理され、抽出フレームのみ解析に使われます。
        </p>
      </main>
    </div>
  );
}

function btn(bg) {
  return {
    marginTop: 12, background: bg, color: bg === "transparent" ? C.mute : "#fff",
    border: bg === "transparent" ? `1px solid ${C.mute}44` : "none",
    borderRadius: 10, padding: "11px 18px", fontSize: 14, fontWeight: 800, cursor: "pointer",
  };
}
