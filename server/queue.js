import { randomUUID } from "node:crypto";
import { saveRunSummary } from "./db.js";

export class JobQueue {
  constructor({ concurrency = 1, worker }) {
    this.concurrency = concurrency;
    this.worker = worker;
    this.jobs = new Map();
    this.pending = [];
    this.activeCount = 0;
    this.subscribers = new Set();
  }

  add(input) {
    const now = new Date().toISOString();
    const job = {
      id: randomUUID(),
      status: "queued",
      progress: "Waiting for an available worker",
      createdAt: now,
      updatedAt: now,
      input,
      result: null,
      error: null
    };

    this.jobs.set(job.id, job);
    this.pending.push(job.id);
    this.emit();
    this.drain();
    return job;
  }

  list() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id) {
    return this.jobs.get(id);
  }

  subscribe(callback) {
    this.subscribers.add(callback);
    callback(this.list());
    return () => this.subscribers.delete(callback);
  }

  update(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return;
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.emit();
  }

  emit() {
    const snapshot = this.list();
    for (const subscriber of this.subscribers) {
      subscriber(snapshot);
    }
  }

  drain() {
    while (this.activeCount < this.concurrency && this.pending.length > 0) {
      const jobId = this.pending.shift();
      const job = this.jobs.get(jobId);
      if (!job) continue;

      this.activeCount += 1;
      this.run(job).finally(() => {
        this.activeCount -= 1;
        this.drain();
      });
    }
  }

  async run(job) {
    this.update(job.id, { status: "running", progress: "Launching browser" });
    try {
      const result = await this.worker({ ...job.input, jobId: job.id }, (progress) => {
        this.update(job.id, { progress });
      });
      await saveRunSummary({ jobId: job.id, result, status: "completed" }).catch(() => {});
      this.update(job.id, {
        status: "completed",
        progress: "Completed",
        result
      });
    } catch (error) {
      const failedResult = error?.result || null;
      await saveRunSummary({
        jobId: job.id,
        result: failedResult,
        status: "failed",
        error: error instanceof Error ? error.message : String(error)
      }).catch(() => {});
      this.update(job.id, {
        status: "failed",
        progress: "Failed",
        result: failedResult,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
}
