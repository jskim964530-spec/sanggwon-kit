import { NextRequest } from "next/server";

// 서울시 교통량 조사자료 통로 (서울 열린데이터광장 data.seoul.go.kr, 서울시 TOPIS)
// ① SpotInfo: 서울 시내 교통량 조사 지점 목록(이름, 좌표)
// ② VolInfo: 한 지점의 하루 중 한 시간 교통량(차로·방향별 대수)
// 키는 Vercel 환경변수 SEOUL_KEY 에서 읽습니다.
//
// 화면에서 부르는 법: /api/traffic?cx=경도&cy=위도  (ymd=20261101, spot=A-01 은 고를 때만)
// 돌려주는 것: 가까운 조사 지점 3곳 + 고른 지점의 0~23시 교통량

const BASE = "http://openapi.seoul.go.kr:8088";

type Row = Record<string, string>;
type Spot = { id: string; 이름: string; lon: number; lat: number; 거리: number };

// 이 교통량 API는 json을 받지 않고 xml로만 답합니다. <row>…</row>를 꺼내 { 이름: 값 }으로 바꿉니다.
async function seoul(key: string, service: string, rest: string): Promise<Row[]> {
  const r = await fetch(`${BASE}/${key}/xml/${service}/1/1000/${rest}`, { cache: "no-store" });
  const text = await r.text();
  const rows = [...text.matchAll(/<row>([\s\S]*?)<\/row>/g)].map((m) =>
    Object.fromEntries([...m[1].matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map((f) => [f[1], f[2].trim()])));
  if (rows.length) return rows;
  const code = text.match(/<CODE>([^<]*)<\/CODE>/)?.[1] ?? "";
  if (code === "INFO-000" || code === "INFO-200") return []; // 데이터 없음
  const msg = text.match(/<MESSAGE>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/MESSAGE>/)?.[1]?.trim() ?? text.slice(0, 120);
  throw new Error(`서울 열린데이터광장 오류 ${code}: ${msg}${code === "INFO-100" ? " (SEOUL_KEY가 맞는지 확인하세요)" : ""}`);
}

// 서울시 좌표(GRS80 TM 중부원점, 미터) → 경도·위도
function tmToLonLat(x: number, y: number): [number, number] {
  const a = 6378137, f = 1 / 298.257222101, e2 = 2 * f - f * f, ep2 = e2 / (1 - e2), k0 = 1;
  const lat0 = (38 * Math.PI) / 180, lon0 = (127 * Math.PI) / 180, x0 = 200000;
  const y0 = y > 520000 ? 600000 : 500000; // 지점에 따라 원점 높이가 다른 자료도 있어 맞춰 줍니다
  const e4 = e2 * e2, e6 = e4 * e2;
  const M = (p: number) => a * ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * p - ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * p)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * p) - ((35 * e6) / 3072) * Math.sin(6 * p));
  const mu = (M(lat0) + (y - y0) / k0) / (a * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu)
    + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) + ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), c = Math.cos(p1), t = Math.tan(p1);
  const C1 = ep2 * c * c, T1 = t * t, N1 = a / Math.sqrt(1 - e2 * s * s), R1 = (a * (1 - e2)) / (1 - e2 * s * s) ** 1.5, D = (x - x0) / (N1 * k0);
  const lat = p1 - ((N1 * t) / R1) * (D ** 2 / 2 - ((5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * ep2) * D ** 4) / 24
    + ((61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * ep2 - 3 * C1 ** 2) * D ** 6) / 720);
  const lon = lon0 + (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 + ((5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * ep2 + 24 * T1 ** 2) * D ** 5) / 120) / c;
  return [(lon * 180) / Math.PI, (lat * 180) / Math.PI];
}

function meters(a: [number, number], b: [number, number]) {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (b[1] - a[1]) * t, dLon = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const ymdOf = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "");

// 조사 지점 목록은 잘 안 바뀌니 서버가 한 번 받아 두고 씁니다
let spotCache: { at: number; rows: Row[] } | null = null;

export async function GET(req: NextRequest) {
  const KEY = process.env.SEOUL_KEY || "";
  if (!KEY) return Response.json({ error: "서울 열린데이터광장 키가 없습니다. Vercel 환경변수에 SEOUL_KEY를 넣어 주세요." }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const cx = Number(sp.get("cx")), cy = Number(sp.get("cy"));
  if (!cx || !cy) return Response.json({ error: "cx, cy(경도, 위도)가 필요합니다." }, { status: 400 });

  try {
    // ① 가까운 조사 지점 3곳
    if (!spotCache || Date.now() - spotCache.at > 86400000) spotCache = { at: Date.now(), rows: await seoul(KEY, "SpotInfo", "") };
    const spots: Spot[] = spotCache.rows
      .map((r) => {
        const [lon, lat] = tmToLonLat(Number(r.grs80tm_x), Number(r.grs80tm_y));
        return { id: r.spot_num, 이름: r.spot_nm, lon, lat, 거리: Math.round(meters([cx, cy], [lon, lat])) };
      })
      .filter((s) => s.id && isFinite(s.lon) && isFinite(s.lat))
      .sort((a, b) => a.거리 - b.거리)
      .slice(0, 3);
    if (!spots.length) return Response.json({ error: "교통량 조사 지점을 찾지 못했어요." }, { status: 404 });
    const spot = spots.find((s) => s.id === sp.get("spot")) ?? spots[0];

    // ② 날짜: 고른 날이 없으면, 자료가 있는 가장 최근 평일을 찾습니다 (자료는 며칠~몇 주 늦게 올라옵니다)
    let ymd = sp.get("ymd") ?? "";
    if (!/^\d{8}$/.test(ymd)) {
      ymd = "";
      const d = new Date(Date.now() + 9 * 3600000); // 한국 시간
      for (let i = 0; i < 60 && !ymd; i++) {
        d.setUTCDate(d.getUTCDate() - 1);
        const w = d.getUTCDay();
        if (w === 0 || w === 6) continue;
        if ((await seoul(KEY, "VolInfo", `${spot.id}/${ymdOf(d)}/12/`)).length) ymd = ymdOf(d);
        else if (i > 14) d.setUTCDate(d.getUTCDate() - 6); // 2주 넘게 없으면 1주씩 건너뜁니다
      }
      if (!ymd) return Response.json({ spots, spot, error: "최근 두 달 안에 이 지점의 교통량 자료가 없어요. 다른 지점을 눌러 보세요." });
    }

    // ③ 0~23시를 한꺼번에 받아 시간마다 대수를 더합니다
    const hours = await Promise.all(Array.from({ length: 24 }, (_, h) => seoul(KEY, "VolInfo", `${spot.id}/${ymd}/${String(h).padStart(2, "0")}/`)));
    const 시간별 = hours.map((rows, h) => {
      let 유입 = 0, 유출 = 0;
      for (const r of rows) (r.io_type === "1" ? (유입 += Number(r.vol) || 0) : (유출 += Number(r.vol) || 0));
      return { 시: h, 합계: 유입 + 유출, 유입, 유출 };
    });
    return Response.json({ 설명: "서울시 교통량 조사자료(TOPIS), 방금 조회", 날짜: ymd, spot, spots, 시간별 });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "서울 열린데이터광장에 연결하지 못했어요." }, { status: 502 });
  }
}
