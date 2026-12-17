import {
  ArrowDown,
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDownToLine,
  ChevronRight,
  CircleCheck,
  Cpu,
  GripVertical,
  ImagePlus,
  ListOrdered,
  Plus,
  RotateCcw,
  ScanLine,
  Trash2,
} from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import type { Mode, SceneManifest } from "@scene";
import { modeIcons } from "./home";
import { captureModes, modeText, type Copy, type Locale } from "./locale";
import { photoMinimum, type ImportedPhoto } from "./media";

export type ComputePreference = "auto" | "cpu" | "gpu";
export interface Progress {
  label: string;
  percent: number;
}
export interface Capabilities {
  wasm: boolean;
  graphics: boolean;
  compute: boolean | null;
}

export function Report({
  scene,
  t,
  locale,
}: {
  scene: SceneManifest;
  t: Copy;
  locale: Locale;
}) {
  const { report } = scene;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return (
    <details className="report" open>
      <summary>
        <ScanLine size={16} />
        {t.report}
      </summary>
      <dl>
        <div>
          <dt>{t.engine}</dt>
          <dd>{report.backend}</dd>
        </div>
        <div>
          <dt>{t.registered}</dt>
          <dd>
            {report.registered} / {report.total}
          </dd>
        </div>
        <div>
          <dt>{t.quality}</dt>
          <dd>{number.format(scene.synthiness)}%</dd>
        </div>
        {typeof report.groups === "number" && (
          <div>
            <dt>{t.groups}</dt>
            <dd>{report.groups}</dd>
          </div>
        )}
        {typeof report.matchedPairs === "number" && (
          <div>
            <dt>{t.matches}</dt>
            <dd>{report.matchedPairs}</dd>
          </div>
        )}
        {typeof report.reprojectionMedianPx === "number" && (
          <div>
            <dt>{t.reprojection}</dt>
            <dd>{number.format(report.reprojectionMedianPx)} px</dd>
          </div>
        )}
        {typeof report.points === "number" && report.points > 0 && (
          <div>
            <dt>{locale === "zh" ? "稀疏点数" : "Sparse points"}</dt>
            <dd>{number.format(report.points)}</dd>
          </div>
        )}
        {typeof report.solveSeconds === "number" && (
          <div>
            <dt>{locale === "zh" ? "重建耗时" : "Reconstruction time"}</dt>
            <dd>{number.format(report.solveSeconds)} s</dd>
          </div>
        )}
      </dl>
      {report.registered < report.total && (
        <p className="settings-hint">
          {locale === "zh"
            ? "未配准照片仍可在网格中浏览。加入重叠区域清晰的中间视角后重试。"
            : "Unregistered photos are still in the grid. Add overlapping views between them and rebuild."}
        </p>
      )}
      {typeof report.groups === "number" && report.groups > 1 && (
        <p className="settings-hint">
          {locale === "zh"
            ? "各组分别使用独立坐标系。请补拍连接不同区域的照片。"
            : "Each group has its own coordinate system. Add photos connecting the separate areas."}
        </p>
      )}
      {report.warnings.length > 0 && (
        <div className="quality-warnings">
          <strong>{t.warnings}</strong>
          <ul>
            {report.warnings.map((warning, index) => (
              <li key={index}>
                {locale === "zh" && warning.startsWith("WebGPU")
                  ? "WebGPU 不可用，已由 WASM CPU 完成匹配。"
                  : warning}
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

export function Editor({
  t,
  locale,
  title,
  onTitle,
  photos,
  onArrange,
  onRemove,
  mode,
  onMode,
  preference,
  onPreference,
  capabilities,
  canBuild,
  progress,
  failed,
  result,
  openViewer,
  exportScene,
  exporting,
  build,
  cancel,
  pick,
  importFiles,
  importing,
  goHome,
}: {
  t: Copy;
  locale: Locale;
  title: string;
  onTitle: (title: string) => void;
  photos: ImportedPhoto[];
  onArrange: (photos: ImportedPhoto[]) => void;
  onRemove: (id: string) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
  preference: ComputePreference;
  onPreference: (preference: ComputePreference) => void;
  capabilities: Capabilities;
  canBuild: boolean;
  progress?: Progress;
  failed: boolean;
  result?: SceneManifest;
  openViewer: () => void;
  exportScene: () => void;
  exporting: boolean;
  build: () => void;
  cancel: () => void;
  pick: () => void;
  importFiles: (files: File[]) => void;
  importing: boolean;
  goHome: () => void;
}) {
  const moved = useRef<string>(null);
  const [target, setTarget] = useState<string>();
  const [drop, setDrop] = useState(false);
  const locked = !!progress || exporting || importing;
  function arrange(id: string, direction: number) {
    const index = photos.findIndex((photo) => photo.id === id);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= photos.length || next === index)
      return;
    const arranged = [...photos];
    arranged.splice(next, 0, arranged.splice(index, 1)[0]);
    onArrange(arranged);
  }
  function receive(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDrop(false);
    if (!locked) importFiles(Array.from(event.dataTransfer.files));
  }
  function sort() {
    onArrange(
      [...photos].sort((a, b) =>
        a.name.localeCompare(b.name, locale, { numeric: true }),
      ),
    );
  }
  return (
    <main className="studio-editor">
      <div className="editor-heading">
        <div className="breadcrumbs">
          <button onClick={goHome}>
            <ArrowLeft size={16} />
            {t.browser}
          </button>
          <ChevronRight size={14} />
          <span>{t.openProject}</span>
        </div>
        <label className="project-title">
          <span>{t.name}</span>
          <input
            type="text"
            placeholder={t.defaultTitle}
            value={title}
            maxLength={160}
            disabled={locked}
            onChange={(event) => onTitle(event.target.value)}
          />
        </label>
      </div>
      <div className="editor-layout">
        <section
          className={`editor-panel photo-panel${drop ? " receiving" : ""}`}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              if (!locked) setDrop(true);
            }
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node))
              setDrop(false);
          }}
          onDrop={receive}
        >
          <div className="panel-heading">
            <div>
              <h1>{t.source}</h1>
              <span>{t.count(photos.length)}</span>
            </div>
            <button
              className="button button-muted"
              onClick={pick}
              disabled={locked}
            >
              <Plus size={17} />
              {t.addMore}
            </button>
          </div>
          {photos.length ? (
            <>
              <div className="sequence-toolbar">
                <button
                  className="button button-quiet"
                  disabled={locked || photos.length < 2}
                  onClick={sort}
                >
                  <ListOrdered size={16} />
                  {t.filename}
                </button>
                <button
                  className="button button-quiet"
                  disabled={locked || photos.length < 2}
                  onClick={() => onArrange([...photos].reverse())}
                >
                  <ArrowDownUp size={16} />
                  {t.reverse}
                </button>
              </div>
              <ol className="photo-sequence">
                {photos.map((photo, index) => (
                  <li
                    className={`sequence-row${target === photo.id ? " drag-target" : ""}`}
                    key={photo.id}
                    onDragOver={(event) => {
                      if (moved.current && !locked) {
                        event.preventDefault();
                        setTarget(photo.id);
                      }
                    }}
                    onDrop={(event) => {
                      if (!moved.current || locked) return;
                      event.preventDefault();
                      arrange(
                        moved.current,
                        index -
                          photos.findIndex((item) => item.id === moved.current),
                      );
                      moved.current = null;
                      setTarget(undefined);
                    }}
                  >
                    <span
                      className="drag-handle"
                      title={t.move}
                      aria-hidden="true"
                      draggable={!locked}
                      onDragStart={(event) => {
                        moved.current = photo.id;
                        event.dataTransfer.setData("text/plain", photo.id);
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        moved.current = null;
                        setTarget(undefined);
                      }}
                    >
                      <GripVertical size={16} />
                    </span>
                    <span className="sequence-index">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <img
                      src={photo.thumbUrl}
                      alt=""
                      loading="lazy"
                      draggable={false}
                    />
                    <div className="photo-name">
                      <strong>{photo.name}</strong>
                      <span>
                        {photo.width} × {photo.height}
                      </span>
                    </div>
                    <div className="row-actions">
                      <button
                        className="button button-icon"
                        aria-label={`${t.up} ${photo.name}`}
                        title={t.up}
                        disabled={locked || index === 0}
                        onClick={() => arrange(photo.id, -1)}
                      >
                        <ArrowUp size={16} />
                      </button>
                      <button
                        className="button button-icon"
                        aria-label={`${t.down} ${photo.name}`}
                        title={t.down}
                        disabled={locked || index === photos.length - 1}
                        onClick={() => arrange(photo.id, 1)}
                      >
                        <ArrowDown size={16} />
                      </button>
                      <button
                        className="button button-icon remove-photo"
                        aria-label={`${t.remove} ${photo.name}`}
                        title={t.remove}
                        disabled={locked}
                        onClick={() => onRemove(photo.id)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <button className="empty-import" onClick={pick} disabled={locked}>
              <ImagePlus size={31} />
              <strong>{importing ? t.importing : t.drop}</strong>
              <span>{t.dropBody}</span>
              <small>{t.upload}</small>
            </button>
          )}
        </section>
        <section className="editor-panel settings-panel">
          <div className="panel-heading">
            <h2>{t.settings}</h2>
          </div>
          <fieldset className="mode-picker" disabled={locked}>
            <legend>{t.capture}</legend>
            {captureModes.map((item) => {
              const Icon = modeIcons[item];
              const [name, description] = modeText[locale][item];
              return (
                <label className={mode === item ? "selected" : ""} key={item}>
                  <input
                    type="radio"
                    name="mode"
                    value={item}
                    checked={item === mode}
                    onChange={() => onMode(item)}
                  />
                  <Icon size={19} />
                  <span>
                    <strong>{name}</strong>
                    <small>{description}</small>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <div className="processing-picker">
            <label htmlFor="compute-preference">
              <Cpu size={17} />
              {t.processing}
            </label>
            <select
              id="compute-preference"
              value={preference}
              disabled={locked}
              onChange={(event) =>
                onPreference(event.target.value as ComputePreference)
              }
            >
              <option value="auto">{t.auto}</option>
              <option value="cpu">{t.cpu}</option>
              <option value="gpu" disabled={capabilities.compute !== true}>
                {t.gpu}
              </option>
            </select>
          </div>
          {!capabilities.wasm && (
            <p className="settings-hint" role="status">
              {t.wasmUnavailable}
            </p>
          )}
          {!progress && photos.length < photoMinimum && (
            <p className="settings-hint">{t.minPhotos}</p>
          )}
          {progress ? (
            <div className="progress-card" role="status">
              <div>
                <strong>{t.working}</strong>
                <span>{progress.percent}%</span>
              </div>
              <progress max={100} value={progress.percent} />
              <small>{progress.label}</small>
              <button onClick={cancel} className="button button-muted">
                {t.cancel}
              </button>
            </div>
          ) : (
            <button
              className="button button-green build-button"
              disabled={!canBuild || locked}
              onClick={build}
            >
              {failed ? <RotateCcw size={18} /> : <ScanLine size={18} />}
              {failed ? t.retry : result ? t.rebuild : t.build}
              <ArrowRight size={17} />
            </button>
          )}
          {result && (
            <div className="project-result">
              <span className="result-heading">
                <CircleCheck size={18} />
                {t.complete}
              </span>
              <Report scene={result} t={t} locale={locale} />
              <div className="result-actions">
                <button
                  className="button button-muted"
                  onClick={openViewer}
                  disabled={locked}
                >
                  {t.result}
                </button>
                <button
                  className="button button-muted"
                  onClick={exportScene}
                  disabled={locked}
                >
                  <ArrowDownToLine size={16} />
                  {t.export}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
