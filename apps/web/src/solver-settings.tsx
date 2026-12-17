import { ChevronDown, Cpu } from "lucide-react";
import type { Mode } from "@scene";
import type { BuildOptions, Health } from "./api";

export function solverStatus(
  mode: Mode,
  options: BuildOptions,
  health: Health | null | undefined,
) {
  const panorama = mode === "panorama";
  const neuralBackend =
    options.backend === "solv3r" || options.backend === "loopmap";
  const backend = panorama && neuralBackend ? "auto" : options.backend;
  const loopmapReady = Boolean(health?.loopmap);
  const loopmapStatus = loopmapReady
    ? "可用"
    : health === undefined
      ? "检查中"
      : "未就绪";
  const loopmapReason =
    health?.loopmapReason || (health === null ? "无法连接本地服务。" : "");
  const ready =
    (backend !== "loopmap" || loopmapReady) &&
    (backend !== "solv3r" || Boolean(health?.solv3r));
  return {
    panorama,
    backend,
    loopmapReady,
    loopmapStatus,
    loopmapReason,
    ready,
  };
}

interface SolverSettingsProps {
  status: ReturnType<typeof solverStatus>;
  health: Health | null | undefined;
  options: BuildOptions;
  onOptions: (options: BuildOptions) => void;
  locked: boolean;
}

export function SolverSettings({
  status,
  health,
  options,
  onOptions,
  locked,
}: SolverSettingsProps) {
  const { panorama, backend, loopmapReady, loopmapStatus, loopmapReason } =
    status;
  return (
    <>
      <label className="field-label" htmlFor="backend">
        重建引擎
      </label>
      <div className="select-field">
        <select
          id="backend"
          className="text-field"
          value={backend}
          disabled={locked}
          aria-describedby={
            panorama ? "panorama-engine" : "loopmap-status loopmap-license"
          }
          onChange={(event) =>
            onOptions({
              ...options,
              backend: event.target.value as BuildOptions["backend"],
            })
          }
        >
          <option value="auto">自动选择</option>
          <option value="geometry">几何重建</option>
          <option value="solv3r" disabled={panorama || !health?.solv3r}>
            Solv3R{panorama || health?.solv3r ? "" : "（未就绪）"}
          </option>
          <option value="loopmap" disabled={panorama || !loopmapReady}>
            LoopMap{panorama || loopmapReady ? "" : `（${loopmapStatus}）`}
          </option>
        </select>
        <ChevronDown size={16} />
      </div>
      {panorama ? (
        <p id="panorama-engine" className="engine-note">
          定点全景使用固定中心旋转求解。
        </p>
      ) : (
        <div className="engine-details">
          <div id="loopmap-status">
            <p>
              <strong>LoopMap</strong>
              <span className={loopmapReady ? "engine-ready" : undefined}>
                {loopmapStatus}
              </span>
            </p>
            {!loopmapReady && loopmapReason && <p>{loopmapReason}</p>}
          </div>
          <p id="loopmap-license">
            LoopMap 及其结果仅限非商业研究使用。
            <a
              href="https://github.com/facebookresearch/loopmap/blob/main/LICENSE"
              target="_blank"
              rel="noreferrer"
            >
              查看许可
            </a>
          </p>
        </div>
      )}
      <p className="engine-caption">
        <Cpu size={15} />
        {health?.cuda ? health.gpu : "可在本机 CPU 上运行"}
      </p>
      <label className="switch-control">
        <input
          type="checkbox"
          role="switch"
          disabled={locked}
          checked={options.refine}
          onChange={(event) =>
            onOptions({ ...options, refine: event.target.checked })
          }
        />
        <span>
          几何精修<small>进一步优化相机位姿</small>
        </span>
      </label>
    </>
  );
}
