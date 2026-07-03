import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  CheckCircle2,
  Clock3,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Play,
  RadioTower,
  Smartphone,
  Sparkles,
  Upload,
  Video,
  XCircle
} from "lucide-react";
import "./styles.css";

const API_BASE = "http://127.0.0.1:4000";

function App() {
  const [jobs, setJobs] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [activeView, setActiveView] = useState("runs");
  const [form, setForm] = useState({
    userId: "demo-user",
    clientId: "demo-client",
    targetType: "web",
    targetPlatform: "android",
    title: "Login smoke test",
    targetUrl: "https://example.com",
    prompt: "Check whether the page loads cleanly, has obvious navigation or primary content, and no visible error state."
  });
  const [appFile, setAppFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_BASE}/api/jobs`)
      .then((response) => response.json())
      .then(setJobs)
      .catch(() => setError("Backend is not reachable yet."));

    const events = new EventSource(`${API_BASE}/api/events`);
    events.onmessage = (event) => {
      const nextJobs = JSON.parse(event.data);
      setJobs(nextJobs);
      setSelectedId((current) => current ?? nextJobs[0]?.id ?? null);
    };
    events.onerror = () => setError("Live queue updates disconnected.");
    return () => events.close();
  }, []);

  const selectedJob = useMemo(
    () => jobs.find((job) => job.id === selectedId) || jobs[0],
    [jobs, selectedId]
  );
  const jobsWithRecordings = jobs.filter((job) => getRecordingUrl(job));
  const jobsWithReports = jobs.filter((job) => job.result?.analysis || job.error);

  async function submitJob(event) {
    event.preventDefault();
    setSubmitting(true);
    setError("");

    try {
      const response = form.targetType === "web"
        ? await fetch(`${API_BASE}/api/jobs`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(form)
          })
        : await submitMobileJob(form, appFile);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not create job");
      setSelectedId(payload.id);
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="appFrame">
      <header className="topbar">
        <div className="logoMark">
          <span>A</span>
          <strong>Autosana Web</strong>
        </div>
        <nav aria-label="Primary">
          <button className={activeView === "runs" ? "active" : ""} onClick={() => setActiveView("runs")}>
            Runs
          </button>
          <button className={activeView === "recordings" ? "active" : ""} onClick={() => setActiveView("recordings")}>
            Recordings
          </button>
          <button className={activeView === "reports" ? "active" : ""} onClick={() => setActiveView("reports")}>
            Reports
          </button>
        </nav>
        <div className="liveBadge">
          <RadioTower aria-hidden="true" />
          <span>Local runner</span>
        </div>
      </header>

      {activeView === "runs" && (
        <RunsView
          error={error}
          form={form}
          jobs={jobs}
          selectedJob={selectedJob}
          setForm={setForm}
          setAppFile={setAppFile}
          setSelectedId={setSelectedId}
          submitJob={submitJob}
          submitting={submitting}
        />
      )}

      {activeView === "recordings" && (
        <RecordingsView jobs={jobsWithRecordings} selectedJob={selectedJob} setSelectedId={setSelectedId} />
      )}

      {activeView === "reports" && (
        <ReportsView jobs={jobsWithReports} selectedJob={selectedJob} setSelectedId={setSelectedId} />
      )}
    </main>
  );
}

async function submitMobileJob(form, appFile) {
  const body = new FormData();
  body.set("userId", form.userId);
  body.set("clientId", form.clientId);
  body.set("title", form.title);
  body.set("targetPlatform", form.targetPlatform);
  body.set("prompt", form.prompt);
  if (appFile) body.set("app", appFile);

  return fetch(`${API_BASE}/api/mobile-jobs`, {
    method: "POST",
    body
  });
}

function RunsView({ error, form, jobs, selectedJob, setAppFile, setForm, setSelectedId, submitJob, submitting }) {
  return (
    <section className="shell runsShell">
      <section className="introPanel">
        <p className="eyebrow">Run your first test in seconds</p>
        <h1>Describe a Test Flow</h1>
        <p>Write test scenarios in natural language. The agent converts them into end-to-end Playwright tests, records the session, and publishes the report once the operation is complete.</p>
        <div className="stepRail">
          <span>1</span>
          <span className="activeStep">2</span>
          <span>3</span>
        </div>
      </section>

      <aside className="composer">
        <div className="brand">
          <div>
            <p className="eyebrow">AI QA agent</p>
            <h2>Tell the browser what to test.</h2>
          </div>
          <Sparkles aria-hidden="true" />
        </div>

        <form onSubmit={submitJob} className="form">
          <div className="segmented" role="group" aria-label="Target type">
            <button
              className={form.targetType === "web" ? "active" : ""}
              type="button"
              onClick={() => setForm({ ...form, targetType: "web" })}
            >
              <ExternalLink aria-hidden="true" />
              Web
            </button>
            <button
              className={form.targetType === "mobile" && form.targetPlatform === "android" ? "active" : ""}
              type="button"
              onClick={() => setForm({ ...form, targetType: "mobile", targetPlatform: "android" })}
            >
              <Smartphone aria-hidden="true" />
              Android
            </button>
            <button
              className={form.targetType === "mobile" && form.targetPlatform === "ios" ? "active" : ""}
              type="button"
              onClick={() => setForm({ ...form, targetType: "mobile", targetPlatform: "ios" })}
            >
              <Smartphone aria-hidden="true" />
              iOS
            </button>
          </div>

          <label>
            <span>User ID</span>
            <input
              value={form.userId}
              onChange={(event) => setForm({ ...form, userId: event.target.value })}
              placeholder="user-123"
              readOnly
            />
          </label>

          <label>
            <span>Client ID</span>
            <input
              value={form.clientId}
              onChange={(event) => setForm({ ...form, clientId: event.target.value })}
              placeholder="client-acme"
            />
          </label>

          <label>
            <span>Run title</span>
            <input
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              placeholder="Checkout regression"
            />
          </label>

          {form.targetType === "web" && (
            <label>
              <span>Target URL</span>
              <input
                value={form.targetUrl}
                onChange={(event) => setForm({ ...form, targetUrl: event.target.value })}
                placeholder="https://your-app.test"
              />
            </label>
          )}

          {form.targetType === "mobile" && (
            <label>
              <span>{form.targetPlatform === "ios" ? "iOS app" : "Android app"}</span>
              <span className="fileInput">
                <Upload aria-hidden="true" />
                <input
                  accept={form.targetPlatform === "ios" ? ".ipa,.app,.zip" : ".apk,.aab"}
                  onChange={(event) => setAppFile(event.target.files?.[0] || null)}
                  type="file"
                />
              </span>
            </label>
          )}

          <label>
            <span>Natural-language test</span>
            <textarea
              value={form.prompt}
              onChange={(event) => setForm({ ...form, prompt: event.target.value })}
              placeholder={form.targetType === "web"
                ? "Example: Search YouTube for Ronaldo, open a video, skip or wait through ads, then seek forward and verify the timestamp changes."
                : "Example: Open the app, sign in with the test user, verify the home screen loads, then open Settings and check the logout button is visible."}
              rows={7}
            />
          </label>

          <button type="submit" disabled={submitting}>
            {submitting ? <Loader2 className="spin" aria-hidden="true" /> : <Play aria-hidden="true" />}
            Run test
          </button>
          {error && <p className="error">{error}</p>}
        </form>
      </aside>

      <section className="queue">
        <div className="panelHeader">
          <div>
            <p className="eyebrow">Run queue</p>
            <h2>{jobs.length} jobs</h2>
          </div>
          <Clock3 aria-hidden="true" />
        </div>

        <JobList
          emptyText="No jobs yet. Queue a test to start the runner."
          jobs={jobs}
          selectedJob={selectedJob}
          setSelectedId={setSelectedId}
        />
      </section>
    </section>
  );
}

function RecordingsView({ jobs, selectedJob, setSelectedId }) {
  const focusedJob = getRecordingUrl(selectedJob) ? selectedJob : jobs[0];

  return (
    <section className="pageShell">
      <section className="pageHeader">
        <div>
          <p className="eyebrow">Recordings</p>
          <h1>Every completed run, replayable.</h1>
        </div>
        <Video aria-hidden="true" />
      </section>
      <section className="libraryGrid">
        <div className="libraryList">
          <JobList
            emptyText="Recordings appear here after a run finishes."
            jobs={jobs}
            selectedJob={focusedJob}
            setSelectedId={setSelectedId}
          />
        </div>
        <div className="libraryDetail">
          {!focusedJob && <p className="empty">Run a test to generate your first recording.</p>}
          {focusedJob && <RecordingDetail job={focusedJob} />}
        </div>
      </section>
    </section>
  );
}

function ReportsView({ jobs, selectedJob, setSelectedId }) {
  const focusedJob = selectedJob?.result?.analysis || selectedJob?.error ? selectedJob : jobs[0];

  return (
    <section className="pageShell">
      <section className="pageHeader">
        <div>
          <p className="eyebrow">Reports</p>
          <h1>Action plans, failures, and findings.</h1>
        </div>
        <FileText aria-hidden="true" />
      </section>
      <section className="libraryGrid">
        <div className="libraryList">
          <JobList
            emptyText="Reports appear here after the agent completes a run."
            jobs={jobs}
            selectedJob={focusedJob}
            setSelectedId={setSelectedId}
          />
        </div>
        <div className="libraryDetail">
          {!focusedJob && <p className="empty">Run a test to generate your first report.</p>}
          {focusedJob && <JobDetails hideRecording job={focusedJob} />}
        </div>
      </section>
    </section>
  );
}

function JobList({ emptyText, jobs, selectedJob, setSelectedId }) {
  return (
    <div className="jobList">
      {jobs.length === 0 && <p className="empty">{emptyText}</p>}
      {jobs.map((job) => (
        <button
          key={job.id}
          className={`jobItem ${selectedJob?.id === job.id ? "active" : ""}`}
          onClick={() => setSelectedId(job.id)}
        >
          <StatusIcon status={job.status} />
          <span>
            <strong>{job.input.title}</strong>
            <small>{job.progress}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

function RecordingDetail({ job }) {
  const targetLabel = getTargetLabel(job);
  return (
    <>
      <div className="panelHeader">
        <div>
          <p className="eyebrow">{job.status}</p>
          <h2>{job.input.title}</h2>
        </div>
        <StatusIcon status={job.status} />
      </div>
      {targetLabel.href ? (
        <a className="target" href={targetLabel.href} target="_blank" rel="noreferrer">
          {targetLabel.text}
          <ExternalLink aria-hidden="true" />
        </a>
      ) : (
        <p className="targetText">{targetLabel.text}</p>
      )}
      <p className="artifactMeta">Client ID: {job.input.clientId || job.result?.clientId || "unknown"}</p>
      <RecordingPlayer job={job} />
    </>
  );
}

function JobDetails({ hideRecording = false, job }) {
  const analysis = job.result?.analysis;
  const targetLabel = getTargetLabel(job);

  return (
    <>
      <div className="panelHeader">
        <div>
          <p className="eyebrow">{job.status}</p>
          <h2>{job.input.title}</h2>
        </div>
        <StatusIcon status={job.status} />
      </div>

      {targetLabel.href ? (
        <a className="target" href={targetLabel.href} target="_blank" rel="noreferrer">
          {targetLabel.text}
          <ExternalLink aria-hidden="true" />
        </a>
      ) : (
        <p className="targetText">{targetLabel.text}</p>
      )}

      <p className="artifactMeta">Client ID: {job.input.clientId || job.result?.clientId || "unknown"}</p>
      <p className="prompt">{job.input.prompt}</p>

      {job.error && <p className="error">{job.error}</p>}

      {analysis && (
        <div className="analysis">
          <div className="score">
            <span>{job.status === "failed" ? "Failed" : analysis.passed === null ? "Needs AI key" : analysis.passed ? "Passed" : "Review"}</span>
            <strong>{Math.round((analysis.confidence || 0) * 100)}%</strong>
          </div>
          <p>{analysis.summary}</p>
          <ResultList title="Findings" items={analysis.findings} />
          <ResultList title="Suggested checks" items={analysis.suggestedChecks} />
        </div>
      )}

      <AutomationPlan metadata={job.result?.metadata} />
      <BrowserEvents events={job.result?.metadata?.browserEvents} />
      {!hideRecording && <RecordingPlayer job={job} />}

      {job.result?.screenshotDataUrl && (
        <div className="screenshotWrap">
          <img src={job.result.screenshotDataUrl} alt={`Screenshot for ${job.input.title}`} />
        </div>
      )}
    </>
  );
}

function RecordingPlayer({ job }) {
  const recordingUrl = getRecordingUrl(job);
  if (!recordingUrl) return null;

  return (
    <div className="recordingWrap">
      <div className="mediaHeader">
        <h3>Screen recording</h3>
        <a href={recordingUrl} download={job.result.videoFileName || `${job.input.title}.webm`}>
          <Download aria-hidden="true" />
          Download
        </a>
      </div>
      <p className="artifactMeta">File: {job.result.videoFileName}</p>
      <video src={recordingUrl} controls />
    </div>
  );
}

function getRecordingUrl(job) {
  if (!job?.result) return "";
  const url = job.result.videoUrl || job.result.videoStorage?.url || job.result.videoDataUrl || "";
  return url.startsWith("/") ? `${API_BASE}${url}` : url;
}

function AutomationPlan({ metadata }) {
  const plan = metadata?.automationPlan;
  const trace = metadata?.automationTrace || [];
  if (!plan && trace.length === 0) return null;

  return (
    <div className="automationPlan">
      <h3>Playwright action plan</h3>
      {plan?.summary && <p>{plan.summary}</p>}
      {plan?.actions?.length > 0 && (
        <ol>
          {plan.actions.map((step, index) => (
            <li key={`${step.action}-${index}`}>
              <strong>{step.action}</strong>
              <span>{step.reason || describeTarget(step.target)}</span>
            </li>
          ))}
        </ol>
      )}
      {trace.length > 0 && (
        <>
          <h3>Executed steps</h3>
          <ol>
            {trace.map((step, index) => (
              <li key={`${step.status}-${index}`} className={step.status === "failed" ? "failedStep" : ""}>
                <strong>{step.status}</strong>
                <span>{step.error || step.reason || step.message || step.action}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

function describeTarget(target = {}) {
  return target.name || target.label || target.placeholder || target.text || target.css || "Target selected by OpenAI";
}

function getTargetLabel(job) {
  if (job?.input?.targetType === "mobile" || job?.result?.targetType === "mobile") {
    const platform = job.input.targetPlatform || job.result?.targetPlatform || "mobile";
    const appKey = job.result?.appArtifact?.key || job.input.appArtifact?.key || "uploaded app";
    const appUrl = job.result?.appArtifact?.url || job.input.appArtifact?.url || "";
    return {
      text: `${platform.toUpperCase()} app: ${appKey}`,
      href: appUrl ? (appUrl.startsWith("/") ? `${API_BASE}${appUrl}` : appUrl) : ""
    };
  }

  return {
    text: job?.input?.targetUrl || job?.result?.targetUrl || "No target URL",
    href: job?.input?.targetUrl || job?.result?.targetUrl || ""
  };
}

function BrowserEvents({ events = [] }) {
  if (!events.length) return null;
  return (
    <div className="eventLog">
      <h3>Captured browser errors</h3>
      <ul>
        {events.map((event, index) => (
          <li key={`${event.type}-${index}`}>
            <strong>{event.type}</strong>
            <span>{event.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResultList({ title, items = [] }) {
  if (!items.length) return null;
  return (
    <div>
      <h3>{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function StatusIcon({ status }) {
  if (status === "completed") return <CheckCircle2 className="ok" aria-hidden="true" />;
  if (status === "failed") return <XCircle className="bad" aria-hidden="true" />;
  if (status === "running") return <Loader2 className="spin running" aria-hidden="true" />;
  return <Clock3 className="queued" aria-hidden="true" />;
}

createRoot(document.getElementById("root")).render(<App />);
