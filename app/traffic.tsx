"use client";

// ─────────────────────────────────────────────────────────────
// 상권 분석 → "시간대별 교통량" 카드
// 가운데에서 가장 가까운 서울시 교통량 조사 지점의 하루(0~23시) 차량 대수를 막대로 보여 줍니다.
// 자료: 서울 열린데이터광장 교통량 조사자료 (서버 통로 app/api/traffic, 키 SEOUL_KEY)
// ─────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";
import type * as MLGL from "maplibre-gl";
import { api } from "@/lib/keys";

type Spot = { id: string; 이름: string; lon: number; lat: number; 거리: number };
type Hour = { 시: number; 합계: number; 유입: number; 유출: number };
type Res = { 날짜?: string; spot?: Spot; spots?: Spot[]; 시간별?: Hour[]; 설명?: string; error?: string };

const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${m}m`);
const day = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)} (${"일월화수목금토"[new Date(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}`).getDay()]})`;

export function Traffic({ center, hasKey, map }: { center: [number, number]; hasKey: boolean; map: MLGL.Map | null }) {
  const [res, setRes] = useState<Res | null>(null);
  const [spotId, setSpotId] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  // 가운데가 바뀌면 가까운 지점부터 다시
  useEffect(() => { setSpotId(""); }, [center]);

  useEffect(() => {
    if (!hasKey) return;
    const n = ++seq.current;
    setBusy(true);
    api(`/api/traffic?cx=${center[0]}&cy=${center[1]}${spotId ? `&spot=${encodeURIComponent(spotId)}` : ""}`)
      .then((r) => r.json())
      .then((j: Res) => { if (n === seq.current) setRes(j); })
      .catch(() => { if (n === seq.current) setRes({ error: "교통량을 불러오지 못했어요." }); })
      .finally(() => { if (n === seq.current) setBusy(false); });
  }, [center, spotId, hasKey]);

  // 지도에 조사 지점 표시
  useEffect(() => {
    const ml = typeof window !== "undefined" ? window.maplibregl : undefined;
    if (!map || !ml || !res?.spot) return;
    const el = document.createElement("div");
    el.className = "traffic-pin";
    el.textContent = "🚗";
    const mk = new ml.Marker({ element: el }).setLngLat([res.spot.lon, res.spot.lat])
      .setPopup(new ml.Popup({ offset: 14 }).setHTML(`<b>교통량 조사 지점</b><br/>${res.spot.이름}`)).addTo(map);
    return () => { mk.remove(); };
  }, [map, res?.spot]);

  const hrs = res?.시간별 ?? [];
  const max = Math.max(1, ...hrs.map((h) => h.합계));
  const total = hrs.reduce((s, h) => s + h.합계, 0);
  const peak = hrs.length ? hrs.reduce((a, b) => (b.합계 > a.합계 ? b : a)) : null;
  const sum = (a: number, b: number) => hrs.filter((h) => h.시 >= a && h.시 < b).reduce((s, h) => s + h.합계, 0);
  const parts: [string, number][] = [["출근 7~9시", sum(7, 10)], ["점심 11~13시", sum(11, 14)], ["퇴근 17~19시", sum(17, 20)], ["밤 21~23시", sum(21, 24)]];

  return (
    <section className="card traffic">
      <h2>시간대별 교통량</h2>
      {!hasKey && (
        <p className="note">
          서울 열린데이터광장(data.seoul.go.kr) 인증키가 있어야 보입니다. 키를 받아 Vercel 환경변수에 <b>SEOUL_KEY</b>로 넣고 다시 배포하세요.
        </p>
      )}
      {hasKey && busy && <p className="note">교통량 불러오는 중… (24시간을 한 번에 받느라 몇 초 걸려요)</p>}
      {hasKey && !busy && res?.error && <div className="msg">{res.error}</div>}

      {hasKey && res?.spots && (
        <div className="radius">
          {res.spots.map((s) => (
            <button key={s.id} className={s.id === res.spot?.id ? "on" : ""} onClick={() => setSpotId(s.id)} title={s.이름}>
              {s.이름} <small>{km(s.거리)}</small>
            </button>
          ))}
        </div>
      )}

      {hasKey && res?.spot && hrs.length > 0 && <>
        <p className="note">
          {res.spot.이름} 지점 · 가운데에서 {km(res.spot.거리)} · {day(res.날짜!)} 하루 {total.toLocaleString("ko-KR")}대
          {res.spot.거리 > 1000 && <><br />※ 조사 지점이 1km 넘게 떨어져 있어요. 큰길의 흐름으로만 참고하세요.</>}
        </p>
        <div className="hours">
          {hrs.map((h) => (
            <div key={h.시} className={`col ${h === peak ? "peak" : ""}`} title={`${h.시}시 ${h.합계.toLocaleString("ko-KR")}대 (유입 ${h.유입.toLocaleString("ko-KR")} · 유출 ${h.유출.toLocaleString("ko-KR")})`}>
              <span style={{ height: `${(h.합계 / max) * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="hours-axis"><span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>23시</span></div>
        {peak && <p className="note">가장 붐비는 때: <b>{peak.시}시</b> ({peak.합계.toLocaleString("ko-KR")}대). 막대에 마우스를 올리면 시간별 대수가 보여요.</p>}
        <h3>때별 합계</h3>
        <table><tbody>
          {parts.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v.toLocaleString("ko-KR")}대 <small>{total ? Math.round((v / total) * 100) : 0}%</small></td></tr>)}
        </tbody></table>
        <p className="note">출처: {res.설명} · 지도의 🚗가 조사 지점입니다.</p>
      </>}
    </section>
  );
}
