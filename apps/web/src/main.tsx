import { ArrowLeft } from "lucide-react";
import {
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import type { SceneManifest } from "@scene";
import {
  api,
  errorText,
  projectUrl,
  type Health,
  type Project,
  type ProjectEdits,
} from "./api";
import { ProjectEditor } from "./editor";
import { NewProject } from "./new-project";
import { Library, ProjectDetail } from "./library";
import { Header, Issue, Loading, StudioLink, navigate } from "./studio-ui";
import "./studio.css";

const Viewer = lazy(() =>
  import("@viewer").then((module) => ({ default: module.Viewer })),
);

type Route =
  | { kind: "library" | "new" | "missing" }
  | { kind: "detail" | "edit" | "view"; id: string };

function readRoute(): Route {
  const path = location.pathname.replace(/\/+$/, "");
  if (!path) return { kind: "library" };
  if (path === "/new") return { kind: "new" };
  const match = /^\/(project|view)\/([^/]+)(\/edit)?$/.exec(path);
  if (!match || (match[1] === "view" && match[3])) return { kind: "missing" };
  try {
    return {
      kind: match[1] === "view" ? "view" : match[3] ? "edit" : "detail",
      id: decodeURIComponent(match[2]),
    };
  } catch {
    return { kind: "missing" };
  }
}

function ViewerRoute({ id }: { id: string }) {
  const [scene, setScene] = useState<SceneManifest>();
  const [error, setError] = useState("");
  const [editError, setEditError] = useState("");
  const [version, setVersion] = useState(0);
  const edits = useRef(Promise.resolve());
  const saved = useRef<Pick<SceneManifest, "start" | "highlights"> | undefined>(
    undefined,
  );
  const unsaved = useRef<
    Pick<SceneManifest, "start" | "highlights"> | undefined
  >(undefined);
  const detailUrl = `/project/${encodeURIComponent(id)}`;

  useEffect(() => {
    let alive = true;
    api.scene(id).then(
      (result) => {
        if (!alive) return;
        saved.current = { start: result.start, highlights: result.highlights };
        setScene(result);
        document.title = `${result.title} · OpenPhotoSynth`;
      },
      (problem) => {
        if (alive) setError(errorText(problem));
      },
    );
    return () => {
      alive = false;
    };
  }, [id, version]);

  const change = useCallback(
    (update: Pick<SceneManifest, "start" | "highlights">) => {
      unsaved.current = update;
      edits.current = edits.current
        .then(async () => {
          const payload: ProjectEdits = {};
          if (update.start !== saved.current?.start)
            payload.start = update.start;
          if (
            JSON.stringify(update.highlights) !==
            JSON.stringify(saved.current?.highlights)
          )
            payload.highlights = update.highlights;
          setEditError("");
          if (Object.keys(payload).length) {
            const result = await api.edit(id, payload);
            saved.current = {
              start: result.start ?? update.start,
              highlights: result.highlights,
            };
          }
          if (unsaved.current === update) unsaved.current = undefined;
        })
        .catch((problem) => {
          setEditError(`无法保存场景编辑。${errorText(problem)}`);
        });
    },
    [id],
  );

  if (error || !scene)
    return (
      <div className="studio">
        <main className="page route-fallback">
          <StudioLink href={detailUrl} className="back-link">
            <ArrowLeft size={16} /> 返回项目
          </StudioLink>
          {error ? (
            <Issue message={error}>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => {
                  setError("");
                  setVersion((value) => value + 1);
                }}
              >
                重试
              </button>
            </Issue>
          ) : (
            <Loading label="正在打开场景" />
          )}
        </main>
      </div>
    );
  return (
    <main className="studio-viewer">
      <Suspense
        fallback={
          <div className="studio">
            <Loading label="正在加载浏览器" />
          </div>
        }
      >
        <Viewer
          scene={scene}
          baseUrl={`${projectUrl(id)}/scene/`}
          onExit={() => {
            void edits.current.then(() => {
              if (!unsaved.current) navigate(detailUrl);
            });
          }}
          onChange={change}
        />
      </Suspense>
      {editError && (
        <div className="studio viewer-notice">
          <Issue message={editError}>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              onClick={() => {
                if (unsaved.current) change(unsaved.current);
              }}
            >
              重试
            </button>
            <StudioLink
              href={detailUrl}
              className="btn btn-secondary btn-small"
            >
              直接退出
            </StudioLink>
          </Issue>
        </div>
      )}
    </main>
  );
}

function ProjectRoute({
  id,
  kind,
  health,
}: {
  id: string;
  kind: "detail" | "edit";
  health: Health | null | undefined;
}) {
  const [project, setProject] = useState<Project>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    api.project(id).then(
      (result) => {
        if (alive) setProject(result);
      },
      (problem) => {
        if (alive) setError(errorText(problem));
      },
    );
    return () => {
      alive = false;
    };
  }, [id, version]);
  useEffect(() => {
    if (project) document.title = `${project.title} · OpenPhotoSynth`;
  }, [project?.title]);

  if (project)
    return kind === "edit" ? (
      <ProjectEditor
        key={project.id}
        project={project}
        onProject={setProject}
        health={health}
      />
    ) : (
      <ProjectDetail
        key={project.id}
        project={project}
        onProject={setProject}
      />
    );
  return (
    <main className="page route-fallback">
      <StudioLink href="/" className="back-link">
        <ArrowLeft size={16} /> 影像库
      </StudioLink>
      {error ? (
        <Issue message={error}>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            onClick={() => {
              setError("");
              setVersion((value) => value + 1);
            }}
          >
            重试
          </button>
        </Issue>
      ) : (
        <Loading label="正在读取项目" />
      )}
    </main>
  );
}

function LibraryRoute() {
  const [projects, setProjects] = useState<Project[]>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    document.title = "影像库 · OpenPhotoSynth";
  }, []);
  useEffect(() => {
    let alive = true;
    api.projects().then(
      (result) => {
        if (alive) setProjects(result);
      },
      (problem) => {
        if (alive) setError(errorText(problem));
      },
    );
    return () => {
      alive = false;
    };
  }, [version]);
  return (
    <Library
      projects={projects}
      error={error}
      retry={() => {
        setError("");
        setVersion((value) => value + 1);
      }}
    />
  );
}

function App() {
  const [route, setRoute] = useState(readRoute);
  const [health, setHealth] = useState<Health | null>();
  useEffect(() => {
    const change = () => setRoute(readRoute());
    window.addEventListener("popstate", change);
    return () => window.removeEventListener("popstate", change);
  }, []);
  useEffect(() => {
    let alive = true;
    async function update() {
      try {
        const state = await api.health();
        if (alive) setHealth(state);
      } catch {
        if (alive) setHealth(null);
      }
    }
    void update();
    const interval = window.setInterval(() => void update(), 45000);
    return () => {
      alive = false;
      window.clearInterval(interval);
    };
  }, []);

  if (route.kind === "view")
    return <ViewerRoute key={route.id} id={route.id} />;
  return (
    <div className="studio">
      <Header health={health} />
      {route.kind === "library" && <LibraryRoute />}
      {route.kind === "new" && <NewProject />}
      {(route.kind === "detail" || route.kind === "edit") && (
        <ProjectRoute
          key={`${route.kind}-${route.id}`}
          kind={route.kind}
          id={route.id}
          health={health}
        />
      )}
      {route.kind === "missing" && (
        <main className="page route-fallback">
          <h1>页面不存在</h1>
          <StudioLink className="btn btn-secondary" href="/">
            <ArrowLeft size={16} /> 返回影像库
          </StudioLink>
        </main>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
