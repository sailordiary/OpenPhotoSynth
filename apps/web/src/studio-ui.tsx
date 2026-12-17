import {
  AlertCircle,
  ArrowUpRight,
  CircleCheck,
  Cpu,
  LoaderCircle,
  Plus,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import { activeJob, type Health, type Job, type Project } from "./api";

export function navigate(href: string, replace = false) {
  if (href === location.pathname && !location.search) return;
  history[replace ? "replaceState" : "pushState"]({}, "", href);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

export function StudioLink({
  href = "/",
  onClick,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        navigate(href);
      }}
    />
  );
}

export function Brand() {
  return (
    <StudioLink href="/" className="brand" aria-label="OpenPhotoSynth 影像库">
      <svg
        viewBox="0 0 38 38"
        width="35"
        height="35"
        fill="none"
        aria-hidden="true"
      >
        <rect
          x=".5"
          y=".5"
          width="37"
          height="37"
          rx="9"
          fill="currentColor"
          fillOpacity=".09"
          stroke="currentColor"
          strokeOpacity=".20"
        />
        <path
          d="m11 24 7.7-13 8.3 13H11Zm7.7-13 2.1 16M11 24l9.8 3 6.2-3"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <circle cx="18.7" cy="11" r="1.8" fill="currentColor" />
        <circle cx="11" cy="24" r="1.8" fill="currentColor" />
        <circle cx="27" cy="24" r="1.8" fill="currentColor" />
        <circle cx="20.8" cy="27" r="1.8" fill="currentColor" />
      </svg>
      <span>
        OpenPhoto<span>Synth</span>
      </span>
    </StudioLink>
  );
}

export function Header({ health }: { health: Health | null | undefined }) {
  const gpu = health?.gpu?.trim();
  const status =
    health === undefined
      ? "正在连接"
      : health === null
        ? "连接中断"
        : health.cuda
          ? "GPU 就绪"
          : "CPU 模式";
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand-area">
          <Brand />
          <span className="nav-divider" />
          <StudioLink href="/" className="library-nav">
            影像库
          </StudioLink>
        </div>
        <div className="topbar-actions">
          <span
            className={`health${health ? " connected" : ""}`}
            title={gpu || status}
          >
            <span className="health-indicator" />
            {status}
            {health?.cuda && gpu && (
              <span className="gpu-name">{gpu.replace(/^NVIDIA\s+/i, "")}</span>
            )}
          </span>
          <StudioLink href="/new" className="btn btn-primary header-create">
            <Plus size={17} /> <span>创建项目</span>
          </StudioLink>
        </div>
      </div>
    </header>
  );
}

export function Loading({ label = "正在读取影像" }: { label?: string }) {
  return (
    <div className="loading-block" role="status">
      <LoaderCircle className="spin" size={22} />
      <span>{label}</span>
    </div>
  );
}

export function Issue({
  message,
  children,
}: {
  message: string;
  children?: ReactNode;
}) {
  return (
    <div className="notice" role="alert">
      <AlertCircle size={18} />
      <span>{message}</span>
      {children}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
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
      className={`studio-dialog${wide ? " dialog-wide" : ""}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog-inner">
        <div className="dialog-heading">
          <h2>{title}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export const jobLabels: Record<Job["status"], string> = {
  queued: "等待重建",
  running: "正在重建",
  paused: "已暂停",
  failed: "重建失败",
  cancelled: "已取消",
  done: "重建完成",
};

export function Status({ project }: { project: Project }) {
  const active = activeJob(project.job);
  const label =
    active && project.job
      ? jobLabels[project.job.status]
      : project.ready
        ? "可浏览"
        : project.job?.status === "failed"
          ? "重建失败"
          : "草稿";
  return (
    <span
      className={`project-status${project.ready ? " ready" : ""}${active ? " pending" : ""}`}
    >
      <i />
      {label}
    </span>
  );
}

export function Quality({ project }: { project: Project }) {
  const report = project.report;
  if (!report) return null;
  const loopStats = Array.isArray(report.loopmapStats)
    ? report.loopmapStats
    : [];
  const steps: number[] = loopStats
    .map((window) => window?.executedSteps)
    .filter(Number.isFinite);
  const cached = loopStats.filter((window) => window?.cacheHit).length;
  const percent =
    report.total > 0 ? Math.round((report.registered / report.total) * 100) : 0;
  return (
    <section className="quality-panel" aria-labelledby="quality-heading">
      <div className="section-heading">
        <h2 id="quality-heading">重建质量</h2>
        <span className="eyebrow quality-backend" title="实际求解器">
          <Cpu size={15} /> {report.backend}
        </span>
      </div>
      <div className="quality-stat">
        <span>成功定位的照片</span>
        <strong>
          {report.registered}
          <span> / {report.total}</span>
        </strong>
      </div>
      <progress aria-label="成功定位的照片比例" value={percent} max="100" />
      <dl className="quality-metrics">
        {typeof report.largestGroup === "number" && report.total > 0 && (
          <>
            <dt title="最大连通组内的照片占全部输入的比例">
              最大连通组 · Synthiness
            </dt>
            <dd>{((100 * report.largestGroup) / report.total).toFixed(1)}%</dd>
          </>
        )}
        {typeof report.points === "number" && (
          <>
            <dt>点云</dt>
            <dd>{report.points.toLocaleString()} 点</dd>
          </>
        )}
        {typeof report.reprojectionMedianPx === "number" && (
          <>
            <dt>重投影误差中位数</dt>
            <dd>{report.reprojectionMedianPx} px</dd>
          </>
        )}
        {typeof report.matcher === "string" && (
          <>
            <dt>特征匹配</dt>
            <dd>{report.matcher}</dd>
          </>
        )}
        {typeof report.loopmapWindows === "number" && (
          <>
            <dt>LoopMap 窗口</dt>
            <dd>{report.loopmapWindows} 个</dd>
          </>
        )}
        {steps.length > 0 && (
          <>
            <dt>每窗口迭代</dt>
            <dd>
              {Math.min(...steps)}
              {Math.min(...steps) !== Math.max(...steps) &&
                "–" + Math.max(...steps)}{" "}
              次
            </dd>
          </>
        )}
        {cached > 0 && (
          <>
            <dt>复用窗口缓存</dt>
            <dd>
              {cached} / {loopStats.length}
            </dd>
          </>
        )}
        {typeof report.resectionRetested === "number" &&
          report.resectionRetested > 0 &&
          typeof report.resectionRegistered === "number" && (
            <>
              <dt>三维地标补注册 / 复查</dt>
              <dd>
                {report.resectionRegistered} / {report.resectionRetested} 张
              </dd>
            </>
          )}
        {typeof report.loopClosures === "number" && (
          <>
            <dt>跨组几何回环</dt>
            <dd>{report.loopClosures} 个</dd>
          </>
        )}
        {typeof report.reprojectedBridgePairs === "number" && (
          <>
            <dt>通过三维验证的跨组照片对</dt>
            <dd>{report.reprojectedBridgePairs} 对</dd>
          </>
        )}
        {typeof report.bridgeReprojectionMedianPx === "number" && (
          <>
            <dt>跨组重投影误差中位数</dt>
            <dd>{report.bridgeReprojectionMedianPx} px</dd>
          </>
        )}
        {typeof report.baCameras === "number" && (
          <>
            <dt>BAE 优化</dt>
            <dd>{report.baCameras} 个机位</dd>
          </>
        )}
        {typeof report.mogeDepthViews === "number" && (
          <>
            <dt>MoGe 深度细化</dt>
            <dd>{report.mogeDepthViews} 张</dd>
          </>
        )}
        {typeof report.solveSeconds === "number" && (
          <>
            <dt>求解用时</dt>
            <dd>{report.solveSeconds} 秒</dd>
          </>
        )}
      </dl>
      {report.warnings.length > 0 && (
        <ul className="quality-warnings">
          {report.warnings.map((warning, index) => (
            <li key={`${index}-${warning}`}>
              <AlertCircle size={14} />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}
      {!report.warnings.length && (
        <div className="quality-ok">
          <CircleCheck size={15} /> 重建未报告异常
        </div>
      )}
    </section>
  );
}

export function ViewLink({
  id,
  className = "btn btn-primary",
  children = "打开场景",
}: {
  id: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <StudioLink href={`/view/${encodeURIComponent(id)}`} className={className}>
      {children}
      <ArrowUpRight size={17} />
    </StudioLink>
  );
}
