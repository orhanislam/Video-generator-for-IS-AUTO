/**
 * Dev-only visual harness for the photo → video frame renderer (`renderBrowserFrame` / cover frame).
 * Driven by `e2e/capture-photo-frames.mjs` (puppeteer-core + Chrome) to produce PNG screenshots of
 * the exact canvas pipeline used by the real MP4 export.
 */
import sampleUrl from "../src/client/assets/sample-car-demo.jpg";
import { renderBrowserFrame, renderBrowserCoverFrame } from "../src/client/browser-video-renderer";

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
}

const car: any = {
  id: "demo",
  title: "BMW 520d xDrive M Sport / Pano / Head-Up",
  priceText: "38 900 €",
  priceEur: 38900,
  vatNote: "",
  specs: { year: 2021, powerHp: 190, fuel: "Дизел", transmission: "Автоматична" },
  photos: [],
};
const branding: any = {
  dealerTitle: "IS AUTO",
  dealerSubtitle: "Варна",
  cityAndAddress: "Варна, бул. Цар Освободител 100",
  phone: "0888 123 456",
  showPriceBadge: true,
  showSpecsBar: true,
  showLeasingBar: true,
  showZoneIndicator: true,
  showSubtitles: true,
  accentColor: "#e62e3d",
};

const words = "Страхотен автомобил с богато оборудване и перфектно състояние".split(" ");
const phrase = {
  words: words.map((w, i) => ({ word: w.toUpperCase(), start: i * 0.4, end: i * 0.4 + 0.4, zone: "exterior", segmentId: "s" })),
  startSec: 0,
  endSec: 2.4,
};

(window as any).renderCase = async (name: string) => {
  await (document as any).fonts?.ready;
  const img = await loadImg(sampleUrl);
  const vertical = !name.startsWith("h");
  const W = vertical ? 1080 : 1920;
  const H = vertical ? 1920 : 1080;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const interior = name.includes("interior");
  const mk = (zone: string) => ({
    slide: { photo: { shotTag: undefined, exactBadgeBg: interior ? "Табло и мултимедия" : "Преден 3/4 изглед" }, img },
    zone,
    startSec: 0,
    endSec: 4,
    motionPreset: 0,
  });
  const brandingForCase: any = name.includes("slid")
    ? { ...branding, overlayLayout: { subtitleYPct: 80, subtitlePlacement: "below" } }
    : branding;
  const phraseForCase: any = name.includes("short")
    ? { ...phrase, words: phrase.words.slice(0, 3) }
    : phrase;
  const shots: any[] = [mk(interior ? "interior" : "exterior")];
  if (name.includes("cover")) {
    renderBrowserCoverFrame({
      ctx, W, H, heroSlide: shots[0].slide, car, branding, aspectRatio: vertical ? "9:16" : "16:9",
    } as any);
  } else {
    renderBrowserFrame({
      ctx, W, H, t: 1.1, shots, phrases: [phraseForCase], car, branding: brandingForCase,
      aspectRatio: vertical ? "9:16" : "16:9",
      framingMode: name.includes("bleed") ? "full_bleed_pan" : "cinema_stage",
    } as any);
  }
  return canvas.toDataURL("image/png");
};
(window as any).harnessReady = true;
