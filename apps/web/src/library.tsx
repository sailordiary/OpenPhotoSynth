import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Download,
  Ellipsis,
  Grid2X2,
  Image,
  Images,
  Layers3,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  activeJob,
  api,
  coverFor,
  dateLabel,
  errorText,
  type Project,
} from "./api";
import { CaptureDiagram, modeInfo } from "./modes";
import {
  Issue,
  Loading,
  Modal,
  Quality,
  Status,
  StudioLink,
  ViewLink,
  navigate,
} from "./studio-ui";
import { JobPanel } from "./jobs";

function ProjectImage({
  project,
  eager,
}: {
  project: Project;
  eager?: boolean;
}) {
  const src = coverFor(project, eager);
  return src ? (
    <img
      src={src}
      alt=""
      loading={eager ? "eager" : "lazy"}
      draggable={false}
    />
  ) : (
    <div className="project-image-placeholder">
      <CaptureDiagram mode={project.mode} />
    </div>
  );
}

function ProjectHero({ project }: { project: Project }) {
  const id = encodeURIComponent(project.id);
  const mode = modeInfo(project.mode);
  return (
    <section className="project-hero" aria-labelledby="hero-title">
      <div className="hero-image">
        <ProjectImage project={project} eager />
      </div>
      <div className="hero-content">
        <div className="hero-trail">
          <span />
          <span>最近更新的场景</span>
        </div>
        <div className="hero-bottom">
          <p className="hero-kicker">
            {mode.english.toUpperCase()}
            <span /> {mode.name}
          </p>
          <h2 id="hero-title">{project.title}</h2>
          <p className="hero-meta">
            <Images size={16} />
            {project.order.length || project.assets.length} 张照片
            <span className="meta-divider" />
            {dateLabel(project.updated)}
          </p>
          <div className="hero-actions">
            <ViewLink id={project.id}>进入场景</ViewLink>
            <StudioLink href={`/project/${id}`} className="btn btn-glass">
              项目详情 <ArrowRight size={16} />
            </StudioLink>
          </div>
        </div>
      </div>
    </section>
  );
}

function EmptyLibrary({ hasDraft }: { hasDraft?: boolean }) {
  return (
    <section className="empty-hero">
      <div className="empty-art">
        <CaptureDiagram mode="classic" />
      </div>
      <div className="empty-copy">
        <div className="hero-trail">
          <span />
          <span>空间影像</span>
        </div>
        <h2>{hasDraft ? "继续搭建你的场景" : "建立第一个场景"}</h2>
        <p>
          {hasDraft
            ? "打开下方草稿，添加照片或继续重建。"
            : "添加一组有重叠的照片或一段视频，从不同视角探索拍摄的空间。"}
        </p>
        <StudioLink href="/new" className="btn btn-primary">
          <Plus size={18} /> 创建项目
        </StudioLink>
      </div>
    </section>
  );
}

function ProjectCard({ project }: { project: Project }) {
  const url = `/project/${encodeURIComponent(project.id)}`;
  const mode = modeInfo(project.mode);
  return (
    <StudioLink className="project-card" href={url}>
      <div className="card-image">
        <ProjectImage project={project} />
        <div className="card-mode">{mode.name}</div>
      </div>
      <div className="card-content">
        <div>
          <h3>{project.title}</h3>
          <div className="card-meta">
            <span>{project.order.length} 张照片</span>
            <span className="meta-divider" />
            {dateLabel(project.updated)}
          </div>
        </div>
        <ArrowUpRight className="card-arrow" size={20} />
      </div>
      <div className="card-footer">
        <Status project={project} />
      </div>
    </StudioLink>
  );
}

export function Library({
  projects,
  error,
  retry,
}: {
  projects?: Project[];
  error: string;
  retry: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "ready" | "draft">("all");
  const [sortAsc, setSortAsc] = useState(false);
  const ordered = useMemo(
    () =>
      [...(projects ?? [])].sort((a, b) => b.updated.localeCompare(a.updated)),
    [projects],
  );
  const recent = ordered.find((project) => project.ready);
  const visible = (sortAsc ? [...ordered].reverse() : ordered).filter(
    (project) => {
      const needle = query.trim().toLowerCase();
      return (
        (filter === "all" ||
          (filter === "ready" ? project.ready : !project.ready)) &&
        (!needle ||
          `${project.title} ${modeInfo(project.mode).name} ${modeInfo(project.mode).english}`
            .toLowerCase()
            .includes(needle))
      );
    },
  );
  return (
    <main className="page library-page">
      <div className="library-heading">
        <div>
          <h1>影像库</h1>
          <p>浏览、创建和管理你的空间影像。</p>
        </div>
        <div className="library-count">
          <Layers3 size={17} />
          <strong>{projects?.length ?? "–"}</strong> 个项目
        </div>
      </div>
      {error && (
        <Issue message={error}>
          <button className="btn btn-secondary btn-small" onClick={retry}>
            重新连接
          </button>
        </Issue>
      )}
      {!projects && !error && <Loading label="正在读取影像库" />}
      {projects &&
        (recent ? (
          <ProjectHero project={recent} />
        ) : (
          <EmptyLibrary hasDraft={projects.length > 0} />
        ))}
      {projects && projects.length > 0 && (
        <section className="collection" aria-labelledby="collection-title">
          <div className="collection-heading">
            <div className="collection-title">
              <Grid2X2 size={19} />
              <h2 id="collection-title">所有项目</h2>
              <span>{visible.length}</span>
            </div>
            <div className="collection-controls">
              <div className="filter-group" aria-label="按状态筛选">
                {(
                  [
                    ["all", "全部"],
                    ["ready", "可浏览"],
                    ["draft", "草稿"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={filter === value}
                    className={filter === value ? "active" : ""}
                    onClick={() => setFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="search-box">
                <Search size={16} />
                <input
                  placeholder="搜索项目"
                  aria-label="搜索项目"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query && (
                  <button
                    className="clear-search"
                    aria-label="清除搜索"
                    onClick={() => setQuery("")}
                  >
                    <X size={15} />
                  </button>
                )}
              </label>
              <button
                className="icon-btn sort-btn"
                title={sortAsc ? "按更新从旧到新" : "按更新从新到旧"}
                aria-label={sortAsc ? "切换为最新优先" : "切换为最早优先"}
                onClick={() => setSortAsc((value) => !value)}
              >
                <ArrowDown size={18} className={sortAsc ? "ascending" : ""} />
              </button>
            </div>
          </div>
          {visible.length ? (
            <div className="project-grid">
              {visible.map((project) => (
                <ProjectCard key={project.id} project={project} />
              ))}
            </div>
          ) : (
            <div className="empty-search">
              <Search size={24} />
              <p>没有符合条件的项目</p>
              <button
                className="text-btn"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                清除筛选
              </button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}

interface DetailProps {
  project: Project;
  onProject: (project: Project) => void;
}

export function ProjectDetail({ project, onProject }: DetailProps) {
  const [dialog, setDialog] = useState<"title" | "cover" | "delete" | null>(
    null,
  );
  const [menu, setMenu] = useState(false);
  const [title, setTitle] = useState(project.title);
  const [start, setStart] = useState(project.start || project.order[0]);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const id = encodeURIComponent(project.id);
  const mode = modeInfo(project.mode);
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const photos = project.order
    .map((key) => assets.get(key))
    .filter((asset) => asset !== undefined);
  const rebuilding = activeJob(project.job);

  function open(next: NonNullable<typeof dialog>) {
    setDialogError("");
    setMenu(false);
    setTitle(project.title);
    setStart(project.start || project.order[0]);
    setDialog(next);
  }

  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    setDialogError("");
    try {
      await action();
    } catch (problem) {
      setDialogError(errorText(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page detail-page">
      <StudioLink href="/" className="back-link">
        <ArrowLeft size={16} /> 影像库
      </StudioLink>
      <div className="detail-hero">
        <ProjectImage project={project} eager />
        <div className="detail-hero-content">
          <Status project={project} />
          <p className="hero-kicker">
            {mode.english.toUpperCase()}
            <span />
            {mode.name}
          </p>
          <h1>{project.title}</h1>
        </div>
      </div>
      <div className="detail-toolbar">
        <div className="detail-summary">
          <span>
            <Images size={17} />
            {project.order.length} 张照片
          </span>
          <span className="meta-divider" />
          <span>更新于 {dateLabel(project.updated)}</span>
        </div>
        <div className="detail-actions">
          {!rebuilding && (
            <StudioLink
              href={`/project/${id}/edit`}
              className="btn btn-secondary"
            >
              <Pencil size={16} /> 编辑项目
            </StudioLink>
          )}
          {project.ready && (
            <a
              href={api.exportUrl(project.id)}
              target="_blank"
              rel="noopener"
              className="btn btn-secondary"
            >
              <Download size={16} /> 导出 ZIP
            </a>
          )}
          {project.ready && <ViewLink id={project.id} />}
          <div className="action-menu-wrap">
            <button
              type="button"
              aria-label="更多项目操作"
              aria-expanded={menu}
              className="icon-btn"
              disabled={rebuilding}
              onClick={() => setMenu((value) => !value)}
            >
              <Ellipsis size={20} />
            </button>
            {menu && (
              <>
                <button
                  className="menu-dismiss"
                  type="button"
                  aria-label="收起项目操作"
                  onClick={() => setMenu(false)}
                />
                <div className="action-menu">
                  <button type="button" onClick={() => open("title")}>
                    <Pencil size={16} />
                    修改标题
                  </button>
                  {project.ready && photos.length > 0 && (
                    <button type="button" onClick={() => open("cover")}>
                      <Image size={16} />
                      设置封面
                    </button>
                  )}
                  <button
                    type="button"
                    className="danger-text"
                    onClick={() => open("delete")}
                  >
                    <Trash2 size={16} />
                    删除项目
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {project.job && project.job.status !== "done" && (
        <JobPanel project={project} onProject={onProject} />
      )}
      <div className="detail-section-grid">
        <section className="detail-photos">
          <div className="section-heading">
            <h2>项目照片</h2>
            <span className="eyebrow">{photos.length} 张</span>
          </div>
          {photos.length ? (
            <div className="detail-thumbnails">
              {photos.map((asset) => (
                <figure key={asset.id}>
                  <img src={asset.thumb} alt={asset.name} loading="lazy" />
                  <figcaption title={asset.name}>{asset.name}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <p className="secondary-text">这个项目还没有选用照片。</p>
          )}
        </section>
        <Quality project={project} />
      </div>
      {dialog === "title" && (
        <Modal title="修改标题" onClose={() => !busy && setDialog(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!title.trim()) return;
              void perform(async () => {
                onProject(await api.edit(project.id, { title: title.trim() }));
                setDialog(null);
              });
            }}
          >
            <label className="field-label" htmlFor="detail-title">
              项目名称
            </label>
            <input
              id="detail-title"
              className="text-field"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={120}
              required
              autoFocus
            />
            {dialogError && <Issue message={dialogError} />}
            <div className="dialog-actions">
              <button
                className="btn btn-secondary"
                type="button"
                onClick={() => setDialog(null)}
                disabled={busy}
              >
                取消
              </button>
              <button
                className="btn btn-primary"
                type="submit"
                disabled={busy || !title.trim()}
              >
                保存标题
              </button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "cover" && (
        <Modal title="设置封面" onClose={() => !busy && setDialog(null)} wide>
          <p className="secondary-text">
            选择一张照片作为场景封面和打开场景时的起始视角。
          </p>
          <div className="cover-grid">
            {photos.map((asset) => (
              <button
                type="button"
                key={asset.id}
                aria-label={asset.name}
                aria-pressed={start === asset.id}
                onClick={() => setStart(asset.id)}
              >
                <img src={asset.thumb} alt={asset.name} loading="lazy" />
              </button>
            ))}
          </div>
          {dialogError && <Issue message={dialogError} />}
          <div className="dialog-actions">
            <button
              className="btn btn-secondary"
              type="button"
              disabled={busy}
              onClick={() => setDialog(null)}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy || !start}
              onClick={() =>
                void perform(async () => {
                  onProject(await api.edit(project.id, { start }));
                  setDialog(null);
                })
              }
            >
              保存封面
            </button>
          </div>
        </Modal>
      )}
      {dialog === "delete" && (
        <Modal title="删除项目？" onClose={() => !busy && setDialog(null)}>
          <p className="secondary-text">
            “{project.title}
            ”及其照片和重建结果将从影像库中删除。此操作不可撤销。
          </p>
          {dialogError && <Issue message={dialogError} />}
          <div className="dialog-actions">
            <button
              className="btn btn-secondary"
              type="button"
              disabled={busy}
              onClick={() => setDialog(null)}
              autoFocus
            >
              取消
            </button>
            <button
              className="btn btn-danger"
              type="button"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await api.remove(project.id);
                  navigate("/");
                })
              }
            >
              <Trash2 size={16} />
              删除项目
            </button>
          </div>
        </Modal>
      )}
    </main>
  );
}
