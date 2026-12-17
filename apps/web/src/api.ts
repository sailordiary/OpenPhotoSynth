import type { Mode, SceneManifest } from "@scene";

export interface Asset {
  id: string;
  name: string;
  thumb: string;
  width: number;
  height: number;
}

export interface Job {
  id: string;
  status: "queued" | "running" | "paused" | "failed" | "cancelled" | "done";
  progress: number;
  stage: string;
  backend?: BuildOptions["backend"];
  refine?: boolean;
  error?: string;
}

export interface Project {
  id: string;
  title: string;
  mode: Mode;
  created: string;
  updated: string;
  assets: Asset[];
  order: string[];
  start?: string;
  highlights: string[];
  ready: boolean;
  job: Job | null;
  cover?: string;
  report?: SceneManifest["report"];
}

export interface Health {
  cuda: boolean;
  gpu: string;
  solv3r: boolean;
  loopmap: boolean;
  loopmapReason?: string;
}

export interface BuildOptions {
  backend: "auto" | "geometry" | "solv3r" | "loopmap";
  refine: boolean;
}

export interface ProjectEdits {
  title?: string;
  mode?: Mode;
  order?: string[];
  start?: string;
  highlights?: string[];
}

export const projectUrl = (id: string) =>
  `/api/projects/${encodeURIComponent(id)}`;
const jobUrl = (id: string) => `/api/jobs/${encodeURIComponent(id)}`;

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init);
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const detail: unknown = payload?.detail;
    throw new Error(
      typeof detail === "string"
        ? detail
        : `服务请求失败（${response.status}）`,
    );
  }
  return response;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json();
}

function body(method: string, data: object): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  };
}

export const api = {
  health: () => json<Health>("/api/health"),
  projects: () => json<Project[]>("/api/projects"),
  project: (id: string) => json<Project>(projectUrl(id)),
  create: (title: string, mode: Mode) =>
    json<Project>("/api/projects", body("POST", { title, mode })),
  edit: (id: string, edits: ProjectEdits) =>
    json<Project>(projectUrl(id), body("PATCH", edits)),
  remove: (id: string) => request(projectUrl(id), { method: "DELETE" }),
  upload: (id: string, files: File[]) => {
    const data = new FormData();
    for (const file of files) data.append("files", file);
    return json<Asset[]>(`${projectUrl(id)}/assets`, {
      method: "POST",
      body: data,
    });
  },
  build: (id: string, options: BuildOptions) =>
    json<Job>(`${projectUrl(id)}/jobs`, body("POST", options)),
  events: (id: string) => new EventSource(`${jobUrl(id)}/events`),
  jobAction: (id: string, action: "pause" | "resume" | "cancel" | "retry") =>
    json<Job>(`${jobUrl(id)}/${action}`, { method: "POST" }),
  scene: (id: string) => json<SceneManifest>(`${projectUrl(id)}/scene`),
  exportUrl: (id: string) => `${projectUrl(id)}/export`,
};

export function errorText(error: unknown) {
  if (
    error instanceof Error &&
    error.message &&
    error.message !== "Failed to fetch"
  )
    return error.message;
  return "无法连接本地服务，请检查服务是否正在运行。";
}

export function coverFor(project: Project, full = false) {
  const thumb = project.assets.find(
    (asset) => asset.id === (project.start || project.order[0]),
  )?.thumb;
  return (
    (full ? project.cover : thumb) ||
    project.cover ||
    thumb ||
    project.assets[0]?.thumb
  );
}

export function activeJob(job: Job | null | undefined) {
  return (
    job?.status === "queued" ||
    job?.status === "running" ||
    job?.status === "paused"
  );
}

export function dateLabel(date: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date(date))
    .replaceAll("/", ".");
}
