import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Clapperboard,
  LoaderCircle,
  Settings2,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { Mode } from "@scene";
import {
  activeJob,
  api,
  errorText,
  type BuildOptions,
  type Health,
  type Project,
} from "./api";
import { CaptureDiagram, modeInfo, modes } from "./modes";
import { Issue, StudioLink, navigate } from "./studio-ui";
import { JobPanel } from "./jobs";
import { EditorSteps } from "./editor-steps";
import { AssetImport } from "./asset-import";
import { AssetSequence } from "./asset-sequence";
import { SolverSettings, solverStatus } from "./solver-settings";

interface EditorProps {
  project: Project;
  onProject: (project: Project) => void;
  health: Health | null | undefined;
}

export function ProjectEditor({ project, onProject, health }: EditorProps) {
  const [title, setTitle] = useState(project.title);
  const [mode, setMode] = useState(project.mode);
  const [order, setOrder] = useState(project.order);
  const [options, setOptions] = useState<BuildOptions>(() => ({
    backend: project.job?.backend ?? "auto",
    refine: project.job?.refine ?? true,
  }));
  const [upload, setUpload] = useState<{ done: number; total: number }>();
  const [busy, setBusy] = useState<"save" | "build" | null>(null);
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const locked = Boolean(busy || importing || activeJob(project.job));
  const solver = solverStatus(mode, options, health);
  const canBuild =
    !locked && Boolean(title.trim()) && order.length >= 2 && solver.ready;
  const url = `/project/${encodeURIComponent(project.id)}`;
  const changed =
    title.trim() !== project.title ||
    mode !== project.mode ||
    order.join() !== project.order.join();

  useEffect(() => {
    if (!changed) return;
    function confirm(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", confirm);
    return () => window.removeEventListener("beforeunload", confirm);
  }, [changed]);

  function finishImport(current: Project) {
    const before = new Set(project.assets.map((asset) => asset.id));
    setOrder((existing) => [
      ...existing,
      ...current.order.filter(
        (id) => !before.has(id) && !existing.includes(id),
      ),
    ]);
    onProject(current);
  }

  async function save(build: boolean) {
    if (locked || !title.trim() || (build && !canBuild)) return;
    setBusy(build ? "build" : "save");
    setError("");
    try {
      if (changed)
        onProject(
          await api.edit(project.id, { title: title.trim(), mode, order }),
        );
      if (build)
        await api.build(project.id, { ...options, backend: solver.backend });
      navigate(url);
    } catch (problem) {
      setError(errorText(problem));
      setBusy(null);
    }
  }

  return (
    <main className="page editor-page edit-project">
      <StudioLink href={url} className="back-link">
        <ArrowLeft size={16} /> 项目详情
      </StudioLink>
      <div className="editor-heading">
        <div>
          <h1>{project.title}</h1>
          <p>导入素材，调整照片顺序并开始重建。</p>
        </div>
        <EditorSteps active={2} />
      </div>
      {activeJob(project.job) && (
        <JobPanel project={project} onProject={onProject} />
      )}
      <div className="edit-layout">
        <div className="asset-column">
          <AssetImport
            projectId={project.id}
            locked={locked}
            onImporting={setImporting}
            onImported={finishImport}
          />
          <AssetSequence
            assets={project.assets}
            order={order}
            setOrder={setOrder}
            locked={locked}
          />
        </div>
        <aside
          className="editor-panel settings-panel"
          aria-labelledby="settings-heading"
        >
          <div className="section-heading">
            <h2 id="settings-heading">
              <Settings2 size={19} /> 重建设置
            </h2>
          </div>
          <label className="field-label" htmlFor="edit-title">
            项目名称
          </label>
          <input
            id="edit-title"
            className="text-field"
            maxLength={120}
            required
            value={title}
            disabled={locked}
            onChange={(event) => setTitle(event.target.value)}
          />
          <label className="field-label" htmlFor="edit-mode">
            拍摄模式
          </label>
          <div className="select-field">
            <select
              id="edit-mode"
              className="text-field"
              value={mode}
              onChange={(event) => setMode(event.target.value as Mode)}
              disabled={locked}
            >
              {modes.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.english}
                </option>
              ))}
            </select>
            <ChevronDown size={16} />
          </div>
          <div className="settings-guide">
            <CaptureDiagram mode={mode} />
            <p>{modeInfo(mode).summary}</p>
          </div>
          <SolverSettings
            status={solver}
            health={health}
            options={options}
            onOptions={setOptions}
            locked={locked}
          />
          {error && <Issue message={error} />}
          <div className="settings-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canBuild}
              onClick={() => void save(true)}
            >
              {busy === "build" ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Clapperboard size={17} />
              )}{" "}
              开始重建 <ArrowRight size={17} />
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={locked || !title.trim()}
              onClick={() => void save(false)}
            >
              {busy === "save" && <LoaderCircle className="spin" size={16} />}{" "}
              保存项目
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}
