import { useEffect, useState } from "react";
import {
  Aperture,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Camera,
  CircleGauge,
  Crosshair,
  FolderOpen,
  Footprints,
  Github,
  Globe2,
  Layers3,
  Monitor,
  Orbit,
  Play,
  ShieldCheck,
  Upload,
} from "lucide-react";
import type { Mode, SceneManifest } from "@scene";
import {
  captureModes,
  modeText,
  type Copy,
  type LanguageChoice,
  type Locale,
} from "./locale";

export const modeIcons = {
  classic: Aperture,
  panorama: Crosshair,
  spin: Orbit,
  walk: Footprints,
  wall: Layers3,
};

export const examples: Record<Mode, { en: string; zh: string }> = {
  classic: { en: "TUM Office", zh: "慕尼黑工大办公室" },
  panorama: { en: "Sunroom", zh: "阳光房" },
  spin: { en: "Turntable", zh: "转台" },
  walk: { en: "TUM Office", zh: "慕尼黑工大办公室" },
  wall: { en: "Gallery", zh: "画廊" },
};

export const demoBase = (mode: Mode) =>
  new URL(`./demos/${mode}/`, document.baseURI);

export function Header({
  t,
  language,
  onLanguage,
  home,
  openZip,
  showCapabilities,
  onExport,
  onEdit,
  busy,
}: {
  t: Copy;
  language: LanguageChoice;
  onLanguage: (language: LanguageChoice) => void;
  home: () => void;
  openZip?: () => void;
  showCapabilities: () => void;
  onExport?: () => void;
  onEdit?: () => void;
  busy?: boolean;
}) {
  return (
    <header className="studio-header">
      <button
        type="button"
        className="studio-brand"
        onClick={home}
        aria-label={t.home}
      >
        <span className="brand-mark">
          <Aperture size={24} strokeWidth={1.75} />
        </span>
        <span>
          OpenPhoto<span className="brand-synth">Synth</span>
        </span>
      </button>
      <div className="header-actions">
        {onEdit && (
          <button className="button button-quiet exit-viewer" onClick={onEdit}>
            <ArrowLeft size={16} />
            <span>{t.edit}</span>
          </button>
        )}
        {openZip && (
          <button
            className="button button-quiet header-zip"
            onClick={openZip}
            disabled={busy}
          >
            <FolderOpen size={17} />
            <span>{t.zip}</span>
          </button>
        )}
        {onExport && (
          <button
            className="button button-green"
            onClick={onExport}
            disabled={busy}
          >
            <ArrowDownToLine size={16} />
            {t.export}
          </button>
        )}
        <button
          type="button"
          className="button button-icon capability-button"
          title={t.requirements}
          aria-label={t.requirements}
          onClick={showCapabilities}
        >
          <Monitor size={18} />
        </button>
        <label className="language-select" title={t.language}>
          <Globe2 size={17} />
          <select
            aria-label={t.language}
            value={language}
            onChange={(event) =>
              onLanguage(event.target.value as LanguageChoice)
            }
          >
            <option value="auto">{t.automaticLanguage}</option>
            <option value="en">English</option>
            <option value="zh">简体中文</option>
          </select>
        </label>
      </div>
    </header>
  );
}

export function Home({
  t,
  locale,
  mode,
  selectMode,
  choosePhotos,
  openZip,
  tryExample,
  showCapabilities,
  canSolve,
  graphics,
  compute,
  busy,
}: {
  t: Copy;
  locale: Locale;
  mode: Mode;
  selectMode: (mode: Mode) => void;
  choosePhotos: () => void;
  openZip: () => void;
  tryExample: () => void;
  showCapabilities: () => void;
  canSolve: boolean;
  graphics: boolean;
  compute: boolean | null;
  busy: boolean;
}) {
  const [frame, setFrame] = useState(0);
  const [scene, setScene] = useState<SceneManifest>();
  const base = demoBase(mode);
  const cover = new URL("cover.webp", base).href;
  useEffect(() => {
    const controller = new AbortController();
    setFrame(0);
    setScene(undefined);
    void fetch(new URL("scene.json", demoBase(mode)), {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((scene: SceneManifest) => {
        if (
          !controller.signal.aborted &&
          scene.version === 1 &&
          scene.photos.length
        )
          setScene(scene);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [mode]);
  const playlist =
    scene?.mode !== mode
      ? undefined
      : scene?.path.length
        ? scene.path.flatMap(
            (id) => scene.photos.find((photo) => photo.id === id) ?? [],
          )
        : scene?.photos;
  const frames = playlist?.length || 1;
  // The cover is a WebP version of one captured frame.
  const coverIndex = { classic: 15, walk: 6, panorama: 2, wall: 6, spin: 4 }[
    mode
  ];
  const first = Math.max(
    0,
    playlist?.findIndex((p) => p.id === scene?.photos[coverIndex]?.id) ?? 0,
  );
  const photo = frame > 0 ? playlist?.[(frame + first) % frames] : undefined;
  const source = photo ? new URL(photo.preview || photo.src, base).href : cover;
  const move = (direction: number) =>
    setFrame((frame + direction + frames) % frames);
  return (
    <main className="studio-home">
      <section className="studio-hero" aria-label={t.take}>
        <img
          key={mode}
          className="hero-cover"
          src={cover}
          alt=""
          fetchPriority="high"
        />
        {photo && (
          <img
            key={source}
            className="hero-cover hero-frame"
            src={source}
            alt=""
          />
        )}
        <div className="hero-shade" />
        <div className="hero-content">
          <h1>
            {t.heroFirst}
            <br />
            <em>{t.heroSecond}</em>
          </h1>
          <p>{t.heroDescription}</p>
          <div className="hero-actions">
            <button
              className="button button-green"
              onClick={tryExample}
              disabled={busy}
            >
              <Play size={18} fill="currentColor" />
              {t.enter}
            </button>
            <button
              className="button button-glass"
              onClick={choosePhotos}
              disabled={busy}
            >
              <Upload size={18} />
              {t.add}
            </button>
          </div>
        </div>
        <div className="hero-caption">
          <div className="hero-caption-title">
            <span>{modeText[locale][mode][0]}</span>
            <strong>{examples[mode][locale]}</strong>
          </div>
          {frames > 1 && (
            <div className="frame-picker">
              <button
                className="button button-icon"
                onClick={() => move(-1)}
                aria-label={t.previousFrame}
              >
                <ArrowLeft size={17} />
              </button>
              <div>
                <output aria-live="polite">{t.frame(frame + 1, frames)}</output>
                <input
                  type="range"
                  aria-label={t.chooseFrame}
                  min={0}
                  max={frames - 1}
                  value={frame}
                  onChange={(event) => setFrame(Number(event.target.value))}
                />
              </div>
              <button
                className="button button-icon"
                onClick={() => move(1)}
                aria-label={t.nextFrame}
              >
                <ArrowRight size={17} />
              </button>
            </div>
          )}
        </div>
      </section>
      <section className="example-section" aria-label={t.examples}>
        <div className="examples-heading">
          <h2>{t.examples}</h2>
          {scene && <span>{t.count(scene.photos.length)}</span>}
        </div>
        <div className="example-grid">
          {captureModes.map((item) => {
            const Icon = modeIcons[item];
            return (
              <button
                key={item}
                className={`example-card${item === mode ? " selected" : ""}`}
                aria-pressed={item === mode}
                onClick={() => selectMode(item)}
              >
                <img
                  src={new URL("cover.webp", demoBase(item)).href}
                  alt=""
                  loading="lazy"
                />
                <span>
                  <Icon size={16} />
                  <strong>{modeText[locale][item][0]}</strong>
                  <ArrowUpRight size={15} className="example-arrow" />
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <div className="home-footer">
        <span>
          <ShieldCheck size={17} />
          {t.onDevice}
        </span>
        <button
          className="button button-quiet"
          onClick={openZip}
          disabled={busy}
        >
          <FolderOpen size={17} />
          {t.zip}
        </button>
        <button
          className="button button-quiet browser-status"
          title={t.requirements}
          onClick={showCapabilities}
        >
          {canSolve ? <CircleGauge size={17} /> : <Camera size={17} />}
          {compute === null
            ? t.checking
            : [
                canSolve && "WASM CPU",
                compute && "WebGPU",
                graphics ? "WebGL2" : "Canvas 2D",
              ]
                .filter(Boolean)
                .join(" · ")}
        </button>
        <a className="button button-quiet" href="./THIRD_PARTY.md">
          {locale === "zh" ? "示例与第三方署名" : "Credits"}
        </a>
        <a
          className="button button-quiet"
          href={
            locale === "zh"
              ? "https://github.com/sailordiary/OpenPhotoSynth/blob/main/README.zh-CN.md#快速启动"
              : "https://github.com/sailordiary/OpenPhotoSynth#quick-start"
          }
        >
          {locale === "zh" ? "安装本地版" : "Install locally"}
        </a>
        <a
          className="button button-quiet"
          href="https://github.com/sailordiary/OpenPhotoSynth"
        >
          <Github size={17} /> GitHub
        </a>
      </div>
    </main>
  );
}
