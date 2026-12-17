import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { Check, CircleAlert, LoaderCircle, X } from "lucide-react";
import type { Mode, SceneManifest } from "@scene";
import { exportArchive, openArchive } from "./archive";
import {
  Editor,
  Report,
  type Capabilities,
  type ComputePreference,
  type Progress,
} from "./editor";
import { demoBase, examples, Header, Home } from "./home";
import {
  browserLocale,
  buildError,
  copy,
  preferredLocale,
  storage,
  type LanguageChoice,
} from "./locale";
import {
  imageInputTypes,
  importPhoto,
  photoLimit,
  photoMinimum,
  type ImportedPhoto,
} from "./media";
import { sceneResources } from "./scene-resources";
import "./studio.css";

const Viewer = lazy(() =>
  import("@viewer").then(({ Viewer }) => ({ default: Viewer })),
);
const workflowStorage = "photosynth.pages-language";
const progressStages = {
  loading: ["prepare", 0, 14],
  features: ["features", 14, 43],
  matching: ["matching", 43, 72],
  solving: ["solve", 72, 94],
  packaging: ["assemble", 94, 99],
} as const;

type Work = "import" | "open" | "build" | "export";
type Screen = "home" | "editor" | "viewer";
type Notice = {
  kind: "error" | "info" | "success";
  message: string;
  retry?: () => void;
};
interface OpenScene {
  kind: "demo" | "built" | "archive";
  scene: SceneManifest;
  baseUrl: string;
  read: (path: string) => Blob | undefined | Promise<Blob | undefined>;
  dispose?: () => void;
}

function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      className="studio-dialog"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="dialog-content">
        <div className="dialog-heading">
          <h2 id="dialog-title">{title}</h2>
          <button
            className="button button-icon"
            aria-label={
              document.documentElement.lang === "zh-CN" ? "关闭" : "Close"
            }
            onClick={close}
          >
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function getInitialCapabilities(): Capabilities {
  const canvas = document.createElement("canvas");
  let graphics = false;
  try {
    const gl = canvas.getContext("webgl2");
    graphics = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    // The viewer retains a 2D fallback when WebGL is unavailable.
  }
  return {
    wasm:
      typeof WebAssembly === "object" &&
      WebAssembly.validate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)) &&
      typeof Worker === "function" &&
      typeof OffscreenCanvas === "function" &&
      typeof createImageBitmap === "function",
    graphics,
    compute: null,
  };
}

async function hasCompute() {
  try {
    const adapter = await navigator.gpu?.requestAdapter({
      powerPreference: "high-performance",
    });
    return !!adapter && !adapter.info?.isFallbackAdapter;
  } catch {
    return false;
  }
}

function saveFile(blob: Blob, title: string) {
  const url = URL.createObjectURL(blob);
  const element = document.createElement("a");
  element.href = url;
  element.download = `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-").trim() || "OpenPhotoSynth"}.zip`;
  document.body.append(element);
  element.click();
  element.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function App() {
  const [language, setLanguage] = useState(preferredLocale);
  const [detected, setDetected] = useState(browserLocale);
  const locale = language === "auto" ? detected : language;
  const t = copy[locale];
  const [screen, setScreen] = useState<Screen>("home");
  const [demo, selectDemo] = useState<Mode>("classic");
  const [mode, setMode] = useState<Mode>("classic");
  const [preference, setPreference] = useState<ComputePreference>("auto");
  const [title, setTitle] = useState("");
  const [photos, setPhotos] = useState<ImportedPhoto[]>([]);
  const [scene, setScene] = useState<OpenScene>();
  const [dirty, setDirty] = useState(false);
  const [work, setWork] = useState<Work>();
  const [progress, setProgress] = useState<{
    stage: keyof typeof progressStages;
    percent: number;
  }>();
  const [exportProgress, setExportProgress] = useState(0);
  const [notice, setNotice] = useState<Notice>();
  const [failed, setFailed] = useState(false);
  const [capabilities, setCapabilities] = useState(getInitialCapabilities);
  const [dialog, setDialog] = useState<"capabilities" | "leave" | "report">();
  const photoInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController>(null);
  const activeScene = useRef<OpenScene>(undefined);
  const imported = useRef(new Set<string>());
  const revision = useRef(0);
  const builtRevision = useRef(-1);
  const pendingLeave = useRef<() => void>(undefined);

  useEffect(() => {
    const update = () => setDetected(browserLocale());
    window.addEventListener("languagechange", update);
    return () => window.removeEventListener("languagechange", update);
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    document.title = scene
      ? `${scene.scene.title} · OpenPhotoSynth`
      : "OpenPhotoSynth";
  }, [locale, scene]);
  useEffect(() => {
    let active = true;
    void hasCompute().then((compute) => {
      if (active) setCapabilities((value) => ({ ...value, compute }));
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = t.askDiscard;
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, t.askDiscard]);
  useEffect(() => {
    const urls = imported.current;
    return () => {
      operation.current?.abort();
      activeScene.current?.dispose?.();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  function swapScene(next?: OpenScene) {
    activeScene.current?.dispose?.();
    activeScene.current = next;
    setScene(next);
  }
  function resetProject() {
    operation.current?.abort();
    imported.current.forEach((url) => URL.revokeObjectURL(url));
    imported.current.clear();
    setPhotos([]);
    swapScene();
    setMode("classic");
    setPreference("auto");
    setTitle("");
    setFailed(false);
    setNotice(undefined);
    setDirty(false);
    revision.current = 0;
    builtRevision.current = -1;
  }
  function changeProject() {
    setDirty(true);
    revision.current++;
    setFailed(false);
    if (activeScene.current?.kind === "built") swapScene();
  }
  function begin(kind: Work) {
    if (operation.current) return;
    operation.current = new AbortController();
    setNotice(undefined);
    setWork(kind);
    return operation.current;
  }
  function finish(controller: AbortController) {
    if (operation.current !== controller) return;
    operation.current = null;
    setWork(undefined);
    setProgress(undefined);
  }
  function confirmLeave(action: () => void) {
    if (!dirty) action();
    else {
      pendingLeave.current = action;
      setDialog("leave");
    }
  }
  function goHome() {
    if (screen === "home") return;
    confirmLeave(() => {
      resetProject();
      setScreen("home");
    });
  }
  function pickPhotos() {
    photoInput.current?.click();
  }
  function pickZip() {
    zipInput.current?.click();
  }
  function changeLanguage(value: LanguageChoice) {
    setLanguage(value);
    storage(workflowStorage, value);
  }
  async function importFiles(files: File[]) {
    if (!files.length) return;
    const controller = begin("import");
    if (!controller) return;
    setScreen("editor");
    const list: ImportedPhoto[] = [];
    let errors = 0;
    const remaining = photoLimit - photos.length;
    try {
      for (const file of files.slice(0, remaining)) {
        if (controller.signal.aborted) break;
        try {
          const photo = await importPhoto(file);
          if (controller.signal.aborted) URL.revokeObjectURL(photo.thumbUrl);
          else {
            imported.current.add(photo.thumbUrl);
            list.push(photo);
          }
        } catch {
          errors++;
        }
      }
      if (controller.signal.aborted) {
        list.forEach(({ thumbUrl }) => {
          URL.revokeObjectURL(thumbUrl);
          imported.current.delete(thumbUrl);
        });
        return;
      }
      if (list.length) {
        changeProject();
        setPhotos((old) => [...old, ...list]);
      }
      if (errors || files.length > remaining) {
        setNotice({
          kind: "error",
          message: [
            errors ? t.importFailure(errors) : "",
            files.length > remaining ? t.tooMany(photoLimit) : "",
          ]
            .filter(Boolean)
            .join(" "),
        });
      }
    } finally {
      finish(controller);
    }
  }
  async function openZip(file: File) {
    const controller = begin("open");
    if (!controller) return;
    try {
      const archive = await openArchive(file);
      if (controller.signal.aborted) {
        archive.dispose();
        return;
      }
      swapScene({ ...archive, kind: "archive", read: archive.blob });
      setDirty(false);
      setScreen("viewer");
    } catch {
      if (!controller.signal.aborted)
        setNotice({
          kind: "error",
          message: t.zipFailure,
          retry: () => void openZip(file),
        });
    } finally {
      finish(controller);
    }
  }
  async function tryExample() {
    const controller = begin("open");
    if (!controller) return;
    try {
      const base = demoBase(demo);
      const response = await fetch(new URL("scene.json", base), {
        signal: controller.signal,
      });
      if (!response.ok) throw Error("Example unavailable");
      const example: SceneManifest = await response.json();
      if (example.version !== 1 || !example.photos.length)
        throw Error("Example unavailable");
      swapScene({
        kind: "demo",
        scene: { ...example, title: examples[demo][locale] },
        baseUrl: base.href,
        async read(path) {
          const asset = await fetch(new URL(path, base));
          return asset.ok ? asset.blob() : undefined;
        },
      });
      setScreen("viewer");
    } catch {
      if (!controller.signal.aborted)
        setNotice({
          kind: "error",
          message: t.exampleFailure,
          retry: () => void tryExample(),
        });
    } finally {
      finish(controller);
    }
  }
  async function build() {
    const controller = begin("build");
    if (!controller) return;
    setFailed(false);
    setProgress({ stage: "loading", percent: 0 });
    try {
      const { reconstruct } = await import("@browser-sfm");
      controller.signal.throwIfAborted();
      const { scene, assets } = await reconstruct(
        photos.map((photo) => photo.file),
        {
          title: title.trim() || t.defaultTitle,
          mode,
          preference,
          signal: controller.signal,
          onProgress({ stage, done, total }) {
            if (controller.signal.aborted) return;
            const [, start, end] = progressStages[stage];
            const percent = Math.round(
              start +
                (end - start) *
                  (total > 0 ? Math.min(1, Math.max(0, done / total)) : 0),
            );
            setProgress((value) => ({
              stage,
              percent: Math.max(value?.percent ?? 0, percent),
            }));
          },
        },
      );
      controller.signal.throwIfAborted();
      const local = sceneResources(scene, (path) => assets.get(path));
      builtRevision.current = revision.current;
      swapScene({ ...local, kind: "built", read: local.blob });
      setDirty(true);
    } catch (error) {
      setFailed(true);
      setNotice({
        kind: controller.signal.aborted ? "info" : "error",
        message: controller.signal.aborted
          ? t.canceled
          : buildError(error, locale),
      });
    } finally {
      finish(controller);
    }
  }
  async function exportScene() {
    if (!scene) return;
    const controller = begin("export");
    if (!controller) return;
    setExportProgress(0);
    const exporting = scene;
    try {
      const blob = await exportArchive(
        exporting.read,
        exporting.scene,
        setExportProgress,
        controller.signal,
      );
      saveFile(blob, exporting.scene.title);
      if (activeScene.current === exporting) setDirty(false);
      setNotice({ kind: "success", message: t.exported });
    } catch {
      if (!controller.signal.aborted)
        setNotice({
          kind: "error",
          message: t.exportFailure,
          retry: () => void exportScene(),
        });
    } finally {
      finish(controller);
    }
  }
  function viewerExit() {
    if (scene?.kind === "built") setScreen("editor");
    else goHome();
  }
  function updateViewer(edits: Pick<SceneManifest, "start" | "highlights">) {
    if (!activeScene.current || activeScene.current.kind === "demo") return;
    const next = {
      ...activeScene.current,
      scene: { ...activeScene.current.scene, ...edits },
    };
    activeScene.current = next;
    setScene(next);
    setDirty(true);
  }

  const currentResult =
    scene?.kind === "built" && builtRevision.current === revision.current
      ? scene.scene
      : undefined;
  const editingProgress: Progress | undefined = progress
    ? {
        label: t.stage[progressStages[progress.stage][0]],
        percent: progress.percent,
      }
    : undefined;
  const home = screen === "home";
  const viewing = screen === "viewer" && !!scene;
  return (
    <div className={`pages-app${viewing ? " pages-app-viewer" : ""}`}>
      <Header
        t={t}
        language={language}
        onLanguage={changeLanguage}
        home={goHome}
        openZip={home ? pickZip : undefined}
        showCapabilities={() => setDialog("capabilities")}
        onExport={
          viewing && scene.kind !== "demo"
            ? () => void exportScene()
            : undefined
        }
        busy={!!work}
      />
      <input
        ref={photoInput}
        type="file"
        accept={imageInputTypes}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void importFiles(files);
        }}
      />
      <input
        ref={zipInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) confirmLeave(() => void openZip(file));
        }}
      />
      {home && (
        <Home
          t={t}
          locale={locale}
          mode={demo}
          selectMode={selectDemo}
          choosePhotos={pickPhotos}
          openZip={pickZip}
          tryExample={() => void tryExample()}
          showCapabilities={() => setDialog("capabilities")}
          canSolve={capabilities.wasm}
          graphics={capabilities.graphics}
          compute={capabilities.compute}
          busy={!!work}
        />
      )}
      {screen === "editor" && (
        <Editor
          t={t}
          locale={locale}
          title={title}
          onTitle={(value) => {
            changeProject();
            setTitle(value);
          }}
          photos={photos}
          onArrange={(value) => {
            changeProject();
            setPhotos(value);
          }}
          onRemove={(id) => {
            const photo = photos.find((photo) => photo.id === id);
            if (photo) {
              URL.revokeObjectURL(photo.thumbUrl);
              imported.current.delete(photo.thumbUrl);
              changeProject();
              setPhotos(photos.filter((item) => item.id !== id));
            }
          }}
          mode={mode}
          onMode={(value) => {
            changeProject();
            setMode(value);
          }}
          preference={preference}
          onPreference={(value) => {
            changeProject();
            setPreference(value);
          }}
          capabilities={capabilities}
          canBuild={photos.length >= photoMinimum && capabilities.wasm}
          progress={editingProgress}
          failed={failed}
          result={currentResult}
          openViewer={() => {
            setNotice(undefined);
            setScreen("viewer");
          }}
          exportScene={() => void exportScene()}
          exporting={work === "export"}
          build={() => void build()}
          cancel={() => operation.current?.abort()}
          pick={pickPhotos}
          importFiles={(files) => void importFiles(files)}
          importing={work === "import"}
          goHome={goHome}
        />
      )}
      {viewing && (
        <main className="viewer-shell">
          <Suspense
            fallback={
              <p className="viewer-loader">
                <LoaderCircle size={22} />
                {t.loading}
              </p>
            }
          >
            <Viewer
              scene={scene.scene}
              baseUrl={scene.baseUrl}
              locale={locale}
              onExit={viewerExit}
              onChange={scene.kind === "demo" ? undefined : updateViewer}
            />
          </Suspense>
          <button
            className="button button-muted viewer-report"
            onClick={() => setDialog("report")}
          >
            {t.report}
          </button>
        </main>
      )}
      {(work === "open" || work === "export" || work === "import") && (
        <div className="studio-toast" role="status">
          <LoaderCircle size={20} className="spinning" />
          <span>
            {work === "open"
              ? t.loading
              : work === "export"
                ? `${t.exporting} ${Math.round(exportProgress * 100)}%`
                : t.importing}
          </span>
          <button
            className="button button-quiet"
            onClick={() => operation.current?.abort()}
          >
            {t.cancel}
          </button>
        </div>
      )}
      {notice && (
        <div
          className={`studio-toast notice-${notice.kind}`}
          role={notice.kind === "error" ? "alert" : "status"}
        >
          {notice.kind === "success" ? (
            <Check size={20} />
          ) : (
            <CircleAlert size={20} />
          )}
          <span>{notice.message}</span>
          {notice.retry && (
            <button className="button button-quiet" onClick={notice.retry}>
              {t.tryAgain}
            </button>
          )}
          <button
            className="button button-icon"
            aria-label={t.dismiss}
            onClick={() => setNotice(undefined)}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {dialog === "capabilities" && (
        <Modal title={t.requirements} close={() => setDialog(undefined)}>
          <p>{t.capabilityBody}</p>
          <dl className="capability-list">
            {(
              [
                [t.wasm, capabilities.wasm],
                [t.webGl, capabilities.graphics],
                [t.webGpu, capabilities.compute],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={value ? "available" : undefined}>
                  <span />
                  {value
                    ? t.enabled
                    : value === null
                      ? t.checking
                      : t.unavailable}
                </dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
      {dialog === "report" && scene && (
        <Modal title={t.report} close={() => setDialog(undefined)}>
          <Report scene={scene.scene} t={t} locale={locale} />
        </Modal>
      )}
      {dialog === "leave" && (
        <Modal title={t.leaveTitle} close={() => setDialog(undefined)}>
          <p>{t.leaveBody}</p>
          <div className="dialog-actions">
            <button
              className="button button-muted"
              autoFocus
              onClick={() => setDialog(undefined)}
            >
              {t.keep}
            </button>
            <button
              className="button button-green"
              onClick={() => {
                setDialog(undefined);
                pendingLeave.current?.();
                pendingLeave.current = undefined;
              }}
            >
              {t.leave}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
