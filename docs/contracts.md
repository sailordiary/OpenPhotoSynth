# Viewer and API contracts

The React and TypeScript application imports scene types from `@scene`, defined in `packages/scene-format/index.ts`. The `@viewer` entry exports `Viewer` from `packages/viewer/index.tsx`.

```ts
Viewer({
  scene: SceneManifest,
  locale?: "zh" | "en",
  baseUrl: string,
  onExit?: () => void,
  onChange?: (edits: { start: string; highlights: string[] }) => void,
})
```

The viewer fills its parent. `baseUrl` ends in a slash and resolves relative asset URLs. The library opens a scene at `/view/{projectId}`. After unzipping a static export, serve its `index.html` over HTTP so the player can fetch the adjacent `scene.json`. The standalone player omits both callback props.

## Projects and scenes

| Method and path | Input and response |
| --- | --- |
| `GET /api/projects` | Returns the project list. |
| `POST /api/projects` | Accepts `{title, mode}` and returns the new project. |
| `GET /api/projects/{id}` | Returns the project. |
| `PATCH /api/projects/{id}` | Accepts optional `title`, `mode`, `order`, `start`, and `highlights`. A changed mode or order requires reconstruction. |
| `DELETE /api/projects/{id}` | Deletes the project. |
| `POST /api/projects/{id}/assets` | Uploads files in repeated multipart `files` fields and returns newly added assets. Video inputs are decoded to keyframes. |
| `GET /api/projects/{id}/scene` | Returns the scene manifest. Asset paths are relative to `/api/projects/{id}/scene/`. |
| `POST /api/projects/{id}/export` | Returns a standalone ZIP with viewer assets, scene data, and license notices. |

A project includes `id`, `title`, `mode`, ISO dates `created` and `updated`, `assets`, `order`, `highlights`, `ready`, and `job` (which can be null). Ready projects can include `start`, `cover`, and `report`. An asset includes `id`, `name`, `thumb`, `width`, and `height`. The cover and thumbnail URLs are relative to the application origin. `order` holds the enabled asset IDs in their display order.

## Jobs

| Method and path | Input and response |
| --- | --- |
| `POST /api/projects/{id}/jobs` | Accepts `{backend, refine}` and returns a job. Defaults are `auto` and `true`. Other backend values are `geometry`, `solv3r`, and `loopmap`. |
| `GET /api/jobs/{id}` | Returns the current job. |
| `GET /api/jobs/{id}/events` | Streams jobs as Server-Sent Events. |
| `POST /api/jobs/{id}/{pause\|resume\|cancel\|retry}` | Changes job state and returns the job. |
| `GET /api/health` | Reports `cuda`, `gpu`, `solv3r`, `loopmap`, and an optional `loopmapReason`. |

A job includes `id`, `backend`, `status`, `progress` from 0 to 100, `stage`, and an optional `error`. Status values are `queued`, `running`, `paused`, `failed`, `cancelled`, and `done`. API errors include a `detail` field.

`job.backend` and `report.requestedBackend` preserve the request. `report.backend` lists methods retained after verification. For LoopMap, `report.loopmapWindows` counts windows and `report.loopmapStats` lists per-window views, steps, stopping, resolution, schedule, cache hits, and retries after running out of memory. Panorama uses the fixed-center rotational solver.

For LoopMap, `report.loopmapWindowLimit` gives the initial view limit and `report.loopmapWindowRetries` counts retries with fewer views. Per-window `oomRetries` counts resolution reductions. In Classic, `report.mixedWindowRetry` is present when the solver revisits a candidate group pair. Its `accepted` flag records whether the proposed link survived triangulation. Older reports may omit these fields.
