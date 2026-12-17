import {
  CircleCheck,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Square,
} from "lucide-react";
import type { Project } from "./api";
import { useProjectJob } from "./use-project-job";
import { Issue, jobLabels, ViewLink } from "./studio-ui";

export function JobPanel({
  project,
  onProject,
}: {
  project: Project;
  onProject: (project: Project) => void;
}) {
  const { job, busy, error, control } = useProjectJob(project, onProject);
  if (!job) return null;
  const progress = Math.min(100, Math.floor(job.progress));
  const running = job.status === "running" || job.status === "queued";
  const retryable = job.status === "failed" || job.status === "cancelled";
  const engine =
    job.backend === "loopmap"
      ? "LoopMap"
      : job.backend === "solv3r"
        ? "Solv3R"
        : undefined;
  return (
    <section
      className={`job-panel job-${job.status}`}
      aria-labelledby="job-heading"
    >
      <div className="job-main">
        <div className="job-icon">
          {job.status === "done" ? (
            <CircleCheck size={23} />
          ) : running ? (
            <LoaderCircle className="spin" size={22} />
          ) : job.status === "paused" ? (
            <Pause size={21} />
          ) : (
            <Square size={20} />
          )}
        </div>
        <div className="job-info">
          <h2 id="job-heading">{jobLabels[job.status]}</h2>
          <p aria-live="polite">
            {job.stage === jobLabels[job.status]
              ? job.status === "done"
                ? "可以打开场景浏览重建结果。"
                : "空间影像重建"
              : job.stage}
          </p>
          {engine && (
            <p>
              所选引擎 <strong>{engine}</strong>
            </p>
          )}
        </div>
        <strong className="job-percent">
          {progress}
          <span>%</span>
        </strong>
      </div>
      <progress aria-label="重建进度" value={progress} max={100} />
      {job.error && <Issue message={job.error} />}
      {error && <Issue message={error} />}
      <div className="job-actions">
        {running && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null}
            onClick={() => void control("pause")}
          >
            <Pause size={16} /> 暂停
          </button>
        )}
        {job.status === "paused" && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null}
            onClick={() => void control("resume")}
          >
            <Play size={17} /> 继续
          </button>
        )}
        {(running || job.status === "paused") && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null}
            onClick={() => void control("cancel")}
          >
            <Square size={15} /> 取消重建
          </button>
        )}
        {retryable && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null}
            onClick={() => void control("retry")}
          >
            <RotateCcw size={16} /> 重试重建
          </button>
        )}
        {job.status === "done" && project.ready && <ViewLink id={project.id} />}
      </div>
    </section>
  );
}
