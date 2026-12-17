import { useEffect, useRef, useState } from "react";
import { activeJob, api, errorText, type Job, type Project } from "./api";

type Action = Parameters<typeof api.jobAction>[1];

export function useProjectJob(
  project: Project,
  onProject: (project: Project) => void,
) {
  const [job, setJob] = useState(project.job);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const publish = useRef(onProject);
  publish.current = onProject;

  useEffect(() => {
    setJob(project.job);
  }, [project.job]);

  const jobId = job?.id;
  const watching = activeJob(job);
  useEffect(() => {
    if (!jobId || !watching) return;
    let alive = true;
    let refreshing = false;
    let poll: number | undefined;
    const stream = api.events(jobId);

    function startPolling() {
      if (!alive || poll !== undefined) return;
      void refresh();
      poll = window.setInterval(() => void refresh(), 3000);
    }

    async function refresh() {
      if (!alive || refreshing) return;
      refreshing = true;
      try {
        const updated = await api.project(project.id);
        if (alive) {
          setError("");
          publish.current(updated);
        }
      } catch (problem) {
        if (alive) setError(errorText(problem));
      } finally {
        refreshing = false;
      }
    }

    stream.onmessage = (event) => {
      if (!alive) return;
      let next: Job;
      try {
        next = JSON.parse(event.data) as Job;
      } catch {
        startPolling();
        return;
      }
      setError("");
      if (activeJob(next)) setJob(next);
      else {
        stream.close();
        startPolling();
      }
    };
    stream.onopen = () => {
      if (!alive) return;
      window.clearInterval(poll);
      poll = undefined;
      setError("");
    };
    stream.onerror = startPolling;
    return () => {
      alive = false;
      stream.close();
      window.clearInterval(poll);
    };
  }, [jobId, project.id, watching]);

  async function control(action: Action) {
    if (!job) return;
    setError("");
    setBusy(action);
    try {
      const updated = await api.jobAction(job.id, action);
      const current = await api.project(project.id);
      setJob(current.job ?? updated);
      publish.current(current);
    } catch (problem) {
      setError(errorText(problem));
      try {
        publish.current(await api.project(project.id));
      } catch {
        /* The event connection will retry. */
      }
    } finally {
      setBusy(null);
    }
  }

  return { job, busy, error, control };
}
