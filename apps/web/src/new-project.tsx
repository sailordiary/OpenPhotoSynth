import {
  ArrowLeft,
  ArrowRight,
  Check,
  Lightbulb,
  LoaderCircle,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { Mode } from "@scene";
import { api, errorText } from "./api";
import { CaptureDiagram, modeInfo, modes } from "./modes";
import { Issue, StudioLink, navigate } from "./studio-ui";
import { EditorSteps } from "./editor-steps";

function ModeGuide({ mode }: { mode: Mode }) {
  const info = modeInfo(mode);
  return (
    <aside className="mode-guide">
      <div className="guide-diagram">
        <CaptureDiagram mode={mode} />
      </div>
      <div className="guide-copy">
        <p className="guide-kicker">
          <Lightbulb size={15} /> 拍摄指南
        </p>
        <h2>{info.name}</h2>
        <p>{info.guide}</p>
        <ul>
          {info.tips.map((tip) => (
            <li key={tip}>
              <Check size={14} />
              {tip}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

export function NewProject() {
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<Mode>("classic");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    document.title = "创建项目 · OpenPhotoSynth";
  }, []);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.create(title.trim(), mode);
      navigate(`/project/${encodeURIComponent(result.id)}/edit`, true);
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  }

  return (
    <main className="page editor-page new-project">
      <StudioLink href="/" className="back-link">
        <ArrowLeft size={16} /> 影像库
      </StudioLink>
      <div className="editor-heading">
        <div>
          <h1>创建项目</h1>
          <p>为项目命名，并选择与你的拍摄路线相匹配的模式。</p>
        </div>
        <EditorSteps active={1} />
      </div>
      <form onSubmit={create} className="new-project-form">
        <div className="new-project-input">
          <label className="field-label" htmlFor="project-name">
            项目名称
          </label>
          <input
            id="project-name"
            className="text-field"
            placeholder="例如：傍晚的公园"
            value={title}
            maxLength={120}
            required
            onChange={(event) => setTitle(event.target.value)}
            disabled={busy}
          />
        </div>
        <div className="new-mode-layout">
          <fieldset className="mode-fieldset" disabled={busy}>
            <legend>拍摄模式</legend>
            <div className="mode-grid">
              {modes.map((item) => (
                <label
                  className={`mode-option${item.id === mode ? " selected" : ""}`}
                  key={item.id}
                >
                  <input
                    type="radio"
                    name="capture-mode"
                    value={item.id}
                    checked={item.id === mode}
                    onChange={() => setMode(item.id)}
                  />
                  <div className="mode-art">
                    <CaptureDiagram mode={item.id} />
                    <span className="mode-radio" aria-hidden="true">
                      {item.id === mode && <Check size={12} />}
                    </span>
                  </div>
                  <div className="mode-copy">
                    <div>
                      <h3>{item.name}</h3>
                      <span>{item.english}</span>
                    </div>
                    <p>{item.summary}</p>
                  </div>
                </label>
              ))}
            </div>
          </fieldset>
          <ModeGuide mode={mode} />
        </div>
        {error && <Issue message={error} />}
        <div className="editor-form-actions">
          <StudioLink href="/" className="btn btn-secondary">
            取消
          </StudioLink>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!title.trim() || busy}
          >
            {busy ? <LoaderCircle className="spin" size={17} /> : null}{" "}
            继续添加素材 <ArrowRight size={17} />
          </button>
        </div>
      </form>
    </main>
  );
}
