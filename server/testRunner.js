import { chromium } from "playwright";
import OpenAI from "openai";
import { mkdir } from "node:fs/promises";
import { getClientContext } from "./db.js";
import { saveVideoBlob, videoDir } from "./blobStorage.js";
import { runMobileAppTest } from "./mobileRunner.js";

const AGENT_MAX_STEPS = Number(process.env.AGENT_MAX_STEPS || 8);
const AGENT_ALLOWED_ACTIONS = [
  "click",
  "fill",
  "press",
  "select",
  "check",
  "wait",
  "assertVisible",
  "pressPage"
];

let openaiClient = null;

function getOpenAIClient() {
  if (!process.env.OPENAI_API_KEY) return null;
  openaiClient ||= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return openaiClient;
}

export async function runUiTest(input, reportProgress) {
  if (input.targetType === "mobile") {
    const mobileResult = await runMobileAppTest(input, reportProgress);
    if (mobileResult?.runError) {
      throw new UiTestRunError(mobileResult.runError, mobileResult);
    }
    return mobileResult;
  }

  const { userId, clientId = userId || "default-client", title, targetUrl, prompt } = input;
  let browser;
  let context;
  let page;
  let response = null;
  let screenshot = null;
  let metadata = null;
  let result = null;
  let clientContext = null;
  const browserEvents = [];
  const automationTrace = [];
  let automationPlan = null;
  const openai = getOpenAIClient();

  try {
    await mkdir(videoDir, { recursive: true });
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      recordVideo: {
        dir: videoDir,
        size: { width: 1440, height: 1000 }
      }
    });
    page = await context.newPage();
    captureBrowserEvents(page, browserEvents);

    reportProgress("Opening target web application");
    response = await page.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {
      reportProgress("Continuing while the page keeps network connections open");
    });

    reportProgress("Loading client-specific agent memory");
    clientContext = await getClientContext({ clientId, targetUrl, prompt }).catch((error) => {
      browserEvents.push({
        type: "memory",
        level: "warning",
        message: `Client memory unavailable: ${error instanceof Error ? error.message : String(error)}`
      });
      return null;
    });

    reportProgress("Capturing initial UI state");
    screenshot = await page.screenshot({ fullPage: true, type: "png" });
    metadata = await collectPageMetadata(page, response, browserEvents, automationTrace, automationPlan);

    const useYouTubeAutomation = isYouTubeAutomation(targetUrl, prompt);

    if (openai || useYouTubeAutomation) {
      reportProgress(useYouTubeAutomation ? "Preparing hardened YouTube automation plan" : "Starting AI test agent");
      automationPlan = useYouTubeAutomation ? buildLocalActionPlan({ targetUrl, prompt }) : buildAgentPlanShell();
      if (useYouTubeAutomation) {
        browserEvents.push({
          type: "planner",
          level: "info",
          message: "Using hardened local YouTube automation plan for search/play/seek reliability."
        });
        await executeActionPlan(page, automationPlan, automationTrace, reportProgress);
      } else {
        await runAgentLoop({
          page,
          response,
          title,
          targetUrl,
          prompt,
          clientContext,
          browserEvents,
          automationTrace,
          automationPlan,
          reportProgress
        }).catch(async (error) => {
          if (!(error instanceof AgentDecisionError)) {
            throw error;
          }
          browserEvents.push({
            type: "agent",
            level: "warning",
            message: `Agent loop failed, using fallback planner: ${error instanceof Error ? error.message : String(error)}`
          });
          automationPlan = await planPlaywrightActions({ title, targetUrl, prompt, screenshot, metadata, clientContext }).catch((planningError) => {
            browserEvents.push({
              type: "ai-planning",
              level: "warning",
              message: planningError instanceof Error ? planningError.message : String(planningError)
            });
            return buildLocalActionPlan({ targetUrl, prompt });
          });
          await executeActionPlan(page, automationPlan, automationTrace, reportProgress);
        });
      }

      reportProgress("Capturing final UI state");
      screenshot = await page.screenshot({ fullPage: true, type: "png" });
      metadata = await collectPageMetadata(page, response, browserEvents, automationTrace, automationPlan);
    }

    const useOpenAIReview = openai && !useYouTubeAutomation;
    reportProgress(useOpenAIReview ? "Asking OpenAI vision to evaluate the UI" : "Preparing local fallback result");
    const analysis = useOpenAIReview
      ? await analyzeWithVision({ title, prompt, screenshot, metadata }).catch((error) => buildFallbackAnalysis({
          prompt,
          metadata,
          summary: `Playwright completed the run, but OpenAI review failed: ${error instanceof Error ? error.message : String(error)}`
        }))
      : buildFallbackAnalysis({
          prompt,
          metadata,
          summary: useYouTubeAutomation
            ? "Playwright completed the YouTube search/play/seek automation and captured the final page state."
            : undefined
        });

    result = {
      userId,
      clientId,
      title,
      targetUrl,
      prompt,
      metadata,
      analysis,
      screenshotDataUrl: `data:image/png;base64,${screenshot.toString("base64")}`
    };
  } catch (error) {
    result = await buildFailureResult({
      error,
      title,
      userId,
      clientId,
      targetUrl,
      prompt,
      page,
      response,
      screenshot,
      browserEvents,
      automationTrace,
      automationPlan
    });
  } finally {
    result = await attachVideo(result, page, context, reportProgress);
    if (browser) {
      await browser.close();
    }
  }

  if (result?.runError) {
    throw new UiTestRunError(result.runError, result);
  }

  return result;
}

async function collectPageMetadata(page, response, browserEvents = [], automationTrace = [], automationPlan = null) {
  const pageMetadata = await page.evaluate((status) => {
    const visibleText = document.body?.innerText?.replace(/\s+/g, " ").trim().slice(0, 4000) || "";
    const controls = [...document.querySelectorAll("button, a, input, select, textarea")]
      .slice(0, 80)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        text: element.innerText || element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.value || "",
        type: element.getAttribute("type") || "",
        href: element.getAttribute("href") || ""
      }));

    return {
      url: location.href,
      title: document.title,
      status,
      visibleText,
      controls
    };
  }, response?.status() ?? null);

  return {
    ...pageMetadata,
    browserEvents,
    automationPlan,
    automationTrace
  };
}

async function planPlaywrightActions({ title, targetUrl, prompt, screenshot, metadata, clientContext }) {
  const openai = getOpenAIClient();
  if (!openai) throw new Error("OPENAI_API_KEY is not configured.");

  const response = await openai.chat.completions.create({
    model: getPlanningModel(),
    messages: [
      {
        role: "system",
        content:
          "You are a careful Playwright test planner. Convert the user's prompt and current screenshot into a short, safe action plan. Return compact JSON only. Do not invent credentials, payment data, destructive actions, or actions outside the visible app."
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              title,
              targetUrl,
              prompt,
              clientContext: compactClientContext(clientContext),
              metadata,
              allowedActions: [
                "click",
                "fill",
                "press",
                "select",
                "check",
                "wait",
                "assertVisible"
              ],
              targetShape: {
                role: "button | link | textbox | checkbox | combobox",
                name: "accessible name",
                label: "form label",
                placeholder: "input placeholder",
                text: "visible text",
                css: "last resort selector"
              },
              expectedSchema: {
                summary: "short plan summary",
                actions: [
                  {
                    action: "click",
                    target: { role: "button", name: "Sign in" },
                    value: "text for fill/select/press/wait",
                    reason: "why this step is needed"
                  }
                ]
              }
            })
          },
          {
            type: "image_url",
            image_url: {
              url: `data:image/png;base64,${screenshot.toString("base64")}`
            }
          }
        ]
      }
    ],
    response_format: { type: "json_object" },
    temperature: 0.1
  });

  const parsed = JSON.parse(response.choices[0]?.message?.content || "{}");
  return {
    summary: String(parsed.summary || "No action plan returned."),
    actions: Array.isArray(parsed.actions) ? parsed.actions.slice(0, 10) : []
  };
}

function buildAgentPlanShell() {
  return {
    mode: "agent",
    summary: "AI agent loop: observe the page, choose one Playwright action, execute it, then observe again until the test goal is complete.",
    actions: []
  };
}

async function runAgentLoop({
  page,
  response,
  title,
  targetUrl,
  prompt,
  clientContext,
  browserEvents,
  automationTrace,
  automationPlan,
  reportProgress
}) {
  let lastDecision = null;

  for (let stepNumber = 1; stepNumber <= AGENT_MAX_STEPS; stepNumber += 1) {
    reportProgress(`Agent observing page state ${stepNumber} of ${AGENT_MAX_STEPS}`);
    const stepScreenshot = await page.screenshot({ fullPage: true, type: "png" });
    const stepMetadata = await collectPageMetadata(page, response, browserEvents, automationTrace, automationPlan);
    let rawDecision;
    try {
      rawDecision = await decideNextAgentStep({
        title,
        targetUrl,
        prompt,
        clientContext,
        screenshot: stepScreenshot,
        metadata: stepMetadata,
        stepNumber,
        maxSteps: AGENT_MAX_STEPS
      });
    } catch (error) {
      throw new AgentDecisionError(error instanceof Error ? error.message : String(error));
    }

    const decision = normalizeAgentDecision(rawDecision);

    lastDecision = decision;
    automationPlan.actions.push({
      step: stepNumber,
      status: decision.status,
      action: decision.action?.action || null,
      target: decision.action?.target || null,
      value: decision.action?.value || null,
      reason: decision.reason,
      resultSummary: decision.resultSummary
    });

    if (decision.status === "complete") {
      automationTrace.push({
        status: "completed",
        action: "agentComplete",
        reason: decision.reason,
        value: decision.resultSummary || null
      });
      reportProgress("Agent marked the test goal complete");
      return { status: "complete", decision };
    }

    if (decision.status === "failed") {
      automationTrace.push({
        status: "failed",
        action: "agentFailed",
        reason: decision.reason,
        value: decision.resultSummary || null
      });
      throw new Error(decision.resultSummary || decision.reason || "Agent could not complete the requested test.");
    }

    if (!decision.action) {
      throw new Error("Agent returned continue without an executable action.");
    }

    const actionDescription = `${decision.action.action}${decision.reason ? ` - ${decision.reason}` : ""}`;
    reportProgress(`Agent executing action ${stepNumber}: ${decision.action.action}`);

    try {
      await executeAction(page, decision.action);
      automationTrace.push({
        status: "completed",
        action: decision.action.action,
        reason: decision.reason,
        target: decision.action.target || null,
        value: decision.action.value || null
      });
      await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(700);
    } catch (error) {
      automationTrace.push({
        status: "failed",
        action: decision.action.action,
        reason: decision.reason,
        target: decision.action.target || null,
        value: decision.action.value || null,
        error: error instanceof Error ? error.message : String(error)
      });
      throw new Error(`Agent action failed at step ${stepNumber}: ${actionDescription}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  throw new Error(`Agent reached the ${AGENT_MAX_STEPS}-step limit before completing the test.${lastDecision?.resultSummary ? ` Last status: ${lastDecision.resultSummary}` : ""}`);
}

async function decideNextAgentStep({ title, targetUrl, prompt, clientContext, screenshot, metadata, stepNumber, maxSteps }) {
  const openai = getOpenAIClient();
  if (!openai) throw new Error("OPENAI_API_KEY is not configured.");

  const response = await openai.chat.completions.create({
    model: getPlanningModel(),
    messages: [
      {
        role: "system",
        content:
          "You are an autonomous Playwright UI testing agent. At each turn, inspect the screenshot and metadata, decide whether the user's test goal is complete, failed, or needs exactly one next action. Return compact JSON only. Do not invent credentials, payments, destructive actions, or actions outside the visible test flow."
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              title,
              targetUrl,
              prompt,
              clientContext: compactClientContext(clientContext),
              stepNumber,
              maxSteps,
              metadata,
              allowedActions: AGENT_ALLOWED_ACTIONS,
              targetShape: {
                role: "button | link | textbox | checkbox | combobox",
                name: "accessible name",
                label: "form label",
                placeholder: "input placeholder",
                text: "visible text",
                css: "last resort selector"
              },
              expectedSchema: {
                status: "continue | complete | failed",
                reason: "short visible reason for this decision",
                resultSummary: "what has been verified so far",
                action: {
                  action: "click",
                  target: { role: "button", name: "Submit" },
                  value: "text for fill/select/press/wait",
                  reason: "why this action is needed"
                }
              }
            })
          },
          {
            type: "image_url",
            image_url: {
              url: `data:image/png;base64,${screenshot.toString("base64")}`
            }
          }
        ]
      }
    ],
    response_format: { type: "json_object" },
    temperature: 0.1
  });

  return JSON.parse(response.choices[0]?.message?.content || "{}");
}

function normalizeAgentDecision(rawDecision) {
  const status = ["continue", "complete", "failed"].includes(rawDecision?.status)
    ? rawDecision.status
    : "failed";
  const reason = String(rawDecision?.reason || rawDecision?.action?.reason || "No reason returned.").slice(0, 500);
  const resultSummary = String(rawDecision?.resultSummary || "").slice(0, 1000);

  if (status !== "continue") {
    return { status, reason, resultSummary, action: null };
  }

  const rawAction = rawDecision?.action || {};
  const action = String(rawAction.action || "");
  if (!AGENT_ALLOWED_ACTIONS.includes(action)) {
    return {
      status: "failed",
      reason: `Unsupported agent action "${action || "unknown"}".`,
      resultSummary,
      action: null
    };
  }

  return {
    status,
    reason,
    resultSummary,
    action: {
      action,
      target: rawAction.target && typeof rawAction.target === "object" ? rawAction.target : {},
      value: rawAction.value == null ? "" : String(rawAction.value),
      reason: rawAction.reason ? String(rawAction.reason) : reason
    }
  };
}

function buildLocalActionPlan({ targetUrl, prompt }) {
  const query = extractSearchQuery(prompt);
  const host = new URL(targetUrl).hostname.toLowerCase();

  if (host.includes("youtube.com") || host.includes("youtu.be")) {
    const shouldPlayVideo = /\b(play|video|watch)\b/i.test(prompt);
    const shouldTestSeek = /\b(seek|seek bar|progress bar|scrub)\b/i.test(prompt);
    const actions = [
      {
        action: "goto",
        value: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
        reason: "Open YouTube search results for the requested query."
      },
      {
        action: "waitUrlContains",
        value: "search_query=",
        reason: "Confirm YouTube navigated to search results."
      }
    ];

    if (shouldPlayVideo) {
      actions.push(
        {
          action: "openFirstYouTubeVideo",
          reason: "Open the first available YouTube video result."
        },
        {
          action: "waitUrlContains",
          value: "watch",
          reason: "Confirm a YouTube watch page opened."
        }
      );
    }

    if (shouldTestSeek) {
      actions.push(
        {
          action: "skipYouTubeAds",
          reason: "Skip or wait through YouTube ads before testing the main video seek bar."
        },
        {
          action: "wait",
          reason: "Let the main YouTube player settle before seeking."
        },
        {
          action: "verifyYouTubeSeek",
          value: "10",
          reason: "Seek forward and verify the main video timestamp changes."
        },
        {
          action: "wait",
          reason: "Leave the player briefly after the seek action."
        }
      );
    }

    return {
      summary: `Local fallback plan: search YouTube for "${query}"${shouldPlayVideo ? ", open a video" : ""}${shouldTestSeek ? ", and test seek" : ""}.`,
      actions
    };
  }

  return {
    summary: "Local fallback plan: no safe actions inferred without OpenAI.",
    actions: []
  };
}

function isYouTubeAutomation(targetUrl, prompt) {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    return (host.includes("youtube.com") || host.includes("youtu.be")) && /\b(search|play|video|seek)\b/i.test(prompt);
  } catch {
    return false;
  }
}

function extractSearchQuery(prompt) {
  const quoted = prompt.match(/["']([^"']+)["']/);
  if (quoted?.[1]) return quoted[1].trim();

  const youtubeSearch = prompt.match(/\bsearch\s+(?:youtube\s+)?(?:for\s+)?([a-z0-9][a-z0-9\s-]*?)(?:,|\band\b|\bthen\b|\.|$)/i);
  if (youtubeSearch?.[1]) return cleanupSearchQuery(youtubeSearch[1]);

  const searchMatch = prompt.match(/\bsearch(?:\s+for)?\s+(.+?)(?:\s+and\b|\.|$)/i);
  if (searchMatch?.[1]) return cleanupSearchQuery(searchMatch[1]);

  const forMatch = prompt.match(/\bfor\s+(.+?)(?:\s+and\b|\.|$)/i);
  if (forMatch?.[1]) return forMatch[1].replace(/\b(on|in|youtube|search|working|works)\b/gi, "").trim() || "openai";

  return "openai";
}

function cleanupSearchQuery(value) {
  return value
    .replace(/\b(for|on|in|youtube|search|working|works|open|skip|wait|through|ads|appear|then|forward|play|video|test|seek|bar|main|timestamp|changes)\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/^[,\s]+|[,\s]+$/g, "")
    .trim() || "openai";
}

async function executeActionPlan(page, automationPlan, automationTrace, reportProgress) {
  const actions = automationPlan?.actions || [];
  if (actions.length === 0) {
    automationTrace.push({ status: "skipped", message: "OpenAI did not request any Playwright actions." });
    return;
  }

  for (const [index, step] of actions.entries()) {
    const action = String(step.action || "");
    const reason = String(step.reason || "");
    const description = `${index + 1}. ${action}${reason ? ` - ${reason}` : ""}`;
    reportProgress(`Running Playwright action ${index + 1} of ${actions.length}`);

    try {
      await executeAction(page, step);
      automationTrace.push({ status: "completed", action, reason, target: step.target || null, value: step.value || null });
      await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(500);
    } catch (error) {
      automationTrace.push({
        status: "failed",
        action,
        reason,
        target: step.target || null,
        value: step.value || null,
        error: error instanceof Error ? error.message : String(error)
      });
      throw new Error(`Playwright action failed at step ${description}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function executeAction(page, step) {
  const action = String(step.action || "");
  const target = step.target || {};
  const value = step.value == null ? "" : String(step.value);

  if (action === "wait") {
    if (value) {
      await page.getByText(value, { exact: false }).waitFor({ state: "visible", timeout: 10000 });
    } else {
      await page.waitForTimeout(1000);
    }
    return;
  }

  if (action === "waitUrlContains") {
    await page.waitForURL((url) => url.toString().includes(value), { timeout: 15000 });
    return;
  }

  if (action === "goto") {
    await page.goto(value, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    return;
  }

  if (action === "pressPage") {
    await page.keyboard.press(value || "Enter");
    await page.waitForTimeout(1000);
    return;
  }

  if (action === "skipYouTubeAds") {
    await skipYouTubeAds(page);
    return;
  }

  if (action === "verifyYouTubeSeek") {
    await verifyYouTubeSeek(page, Number(value || 10));
    return;
  }

  if (action === "openFirstYouTubeVideo") {
    await openFirstYouTubeVideo(page);
    return;
  }

  const locator = resolveLocator(page, target);

  if (action === "click") {
    await locator.click({ timeout: 10000 });
    return;
  }

  if (action === "fill") {
    await locator.fill(value, { timeout: 10000 });
    return;
  }

  if (action === "press") {
    await locator.press(value || "Enter", { timeout: 10000 });
    return;
  }

  if (action === "select") {
    await locator.selectOption(value, { timeout: 10000 });
    return;
  }

  if (action === "check") {
    await locator.check({ timeout: 10000 });
    return;
  }

  if (action === "assertVisible") {
    await locator.waitFor({ state: "visible", timeout: 10000 });
    return;
  }

  throw new Error(`Unsupported action "${action}"`);
}

async function skipYouTubeAds(page) {
  await page.waitForSelector("video", { timeout: 15000 }).catch(() => {});

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const skipped = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll("button")];
      const skipButton = buttons.find((button) => /skip/i.test(button.textContent || button.ariaLabel || ""));
      if (skipButton) {
        skipButton.click();
        return true;
      }
      return false;
    }).catch(() => false);

    const isAdShowing = await page.evaluate(() => {
      const player = document.querySelector(".html5-video-player");
      return Boolean(player?.classList.contains("ad-showing"));
    }).catch(() => false);

    if (skipped) {
      await page.waitForTimeout(1500);
    }

    if (!isAdShowing) return;
    await page.waitForTimeout(1000);
  }
}

async function openFirstYouTubeVideo(page) {
  await page.waitForURL((url) => url.toString().includes("search_query="), { timeout: 15000 });
  await page.waitForSelector('a[href*="/watch?v="]', { timeout: 15000 });

  const href = await page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href*="/watch?v="]')];
    const link = links.find((candidate) => {
      const hrefValue = candidate.getAttribute("href") || "";
      const text = candidate.textContent || "";
      return hrefValue.includes("/watch?v=") && text.trim().length > 0;
    }) || links[0];
    return link ? new URL(link.getAttribute("href"), location.origin).toString() : null;
  });

  if (!href) {
    throw new Error("No YouTube video result link was found.");
  }

  await page.goto(href, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForURL((url) => url.toString().includes("/watch"), { timeout: 15000 });
}

async function verifyYouTubeSeek(page, seconds) {
  await page.waitForSelector("video", { timeout: 15000 });

  const ready = await page.evaluate(() => {
    const video = document.querySelector("video");
    const player = document.querySelector(".html5-video-player");
    return {
      currentTime: video?.currentTime ?? 0,
      duration: video?.duration ?? 0,
      isAdShowing: Boolean(player?.classList.contains("ad-showing")),
      paused: Boolean(video?.paused)
    };
  });

  if (ready.isAdShowing) {
    throw new Error("Cannot verify seek while a YouTube ad is still showing.");
  }

  if (!Number.isFinite(ready.duration) || ready.duration <= seconds + 5) {
    throw new Error("Cannot verify seek because the video duration is not ready.");
  }

  if (ready.paused) {
    await page.keyboard.press("k");
    await page.waitForTimeout(1000);
  }

  const before = await page.evaluate(() => document.querySelector("video")?.currentTime ?? 0);
  await page.keyboard.press("l");
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => document.querySelector("video")?.currentTime ?? 0);

  if (after < before + Math.max(4, seconds / 2)) {
    throw new Error(`Seek bar did not advance enough. Before: ${before.toFixed(2)}s, after: ${after.toFixed(2)}s.`);
  }
}

function resolveLocator(page, target = {}) {
  const role = target.role ? String(target.role) : "";
  const name = target.name ? String(target.name) : "";
  const label = target.label ? String(target.label) : "";
  const placeholder = target.placeholder ? String(target.placeholder) : "";
  const text = target.text ? String(target.text) : "";
  const css = target.css ? String(target.css) : "";

  if (role && name) return page.getByRole(role, { name, exact: false });
  if (label) return page.getByLabel(label, { exact: false });
  if (placeholder) return page.getByPlaceholder(placeholder, { exact: false });
  if (text) return page.getByText(text, { exact: false });
  if (css) return page.locator(css).first();

  throw new Error("Action target must include role/name, label, placeholder, text, or css.");
}

async function analyzeWithVision({ title, prompt, screenshot, metadata, failureMode = false }) {
  const openai = getOpenAIClient();
  if (!openai) throw new Error("OPENAI_API_KEY is not configured.");

  const response = await openai.chat.completions.create({
    model: failureMode ? getFailureReviewModel() : getReviewModel(),
    messages: [
      {
        role: "system",
        content: failureMode
          ? "You are a senior UI automation failure analyst. Diagnose the failed Playwright run from the screenshot, trace, and browser errors. Return compact JSON only."
          : "You are a senior UI automation tester. Evaluate the screenshot and page metadata against the user's test prompt. Return compact JSON only."
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              title,
              prompt,
              metadata,
              expectedSchema: {
                summary: "short result summary",
                passed: true,
                confidence: 0.0,
                findings: ["specific UI observations"],
                suggestedChecks: ["Playwright assertions or next checks"]
              }
            })
          },
          {
            type: "image_url",
            image_url: {
              url: `data:image/png;base64,${screenshot.toString("base64")}`
            }
          }
        ]
      }
    ],
    response_format: { type: "json_object" },
    temperature: 0.2
  });

  const content = response.choices[0]?.message?.content || "{}";
  return JSON.parse(content);
}

function getPlanningModel() {
  return process.env.OPENAI_PLANNING_MODEL || process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
}

function getReviewModel() {
  return process.env.OPENAI_REVIEW_MODEL || process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
}

function getFailureReviewModel() {
  return process.env.OPENAI_FAILURE_MODEL || process.env.OPENAI_REVIEW_MODEL || "gpt-4o";
}

function compactClientContext(clientContext) {
  if (!clientContext) {
    return {
      profile: null,
      relevantMemories: [],
      recentRunSummaries: []
    };
  }

  return {
    profile: clientContext.profile
      ? {
          id: clientContext.profile.id,
          name: clientContext.profile.name,
          baseUrl: clientContext.profile.baseUrl,
          instructions: String(clientContext.profile.instructions || "").slice(0, 1200),
          localContextPath: clientContext.profile.localContextPath || clientContext.localContextPath || null,
          localArtifactPath: clientContext.profile.localArtifactPath || clientContext.localArtifactPath || null
        }
      : null,
    relevantMemories: (clientContext.memories || []).slice(0, 8).map((memory) => ({
      kind: memory.kind,
      content: String(memory.content || "").slice(0, 800),
      relevanceTags: memory.relevanceTags || []
    })),
    recentRunSummaries: (clientContext.recentRunSummaries || []).slice(0, 5).map((run) => ({
      title: run.title,
      status: run.status,
      summary: String(run.summary || "").slice(0, 600),
      failureReason: run.failureReason ? String(run.failureReason).slice(0, 400) : null
    }))
  };
}

function buildFallbackAnalysis({ prompt, metadata, summary = "Playwright completed the run. Add OPENAI_API_KEY to enable screenshot-based vision analysis." }) {
  const errorFindings = metadata.browserEvents
    .filter((event) => ["console", "pageerror", "dialog", "requestfailed"].includes(event.type))
    .map((event) => `${event.type}: ${event.message}`);

  return {
    summary,
    passed: null,
    confidence: 0,
    findings: [
      `Loaded ${metadata.url} with status ${metadata.status ?? "unknown"}.`,
      `Page title: ${metadata.title || "untitled"}.`,
      `Prompt queued for vision review: ${prompt}`,
      ...errorFindings
    ],
    suggestedChecks: metadata.controls.slice(0, 5).map((control) => {
      const label = control.text || control.type || control.tag;
      return `Expect ${control.tag} "${label}" to be visible`;
    })
  };
}

function captureBrowserEvents(page, browserEvents) {
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) {
      browserEvents.push({
        type: "console",
        level: message.type(),
        message: message.text()
      });
    }
  });

  page.on("pageerror", (error) => {
    browserEvents.push({
      type: "pageerror",
      level: "error",
      message: error.message
    });
  });

  page.on("requestfailed", (request) => {
    browserEvents.push({
      type: "requestfailed",
      level: "error",
      message: `${request.method()} ${request.url()} - ${request.failure()?.errorText || "request failed"}`
    });
  });

  page.on("dialog", async (dialog) => {
    browserEvents.push({
      type: "dialog",
      level: "error",
      message: `${dialog.type()}: ${dialog.message()}`
    });
    await dialog.dismiss().catch(() => {});
  });
}

async function buildFailureResult({ error, title, userId, clientId, targetUrl, prompt, page, response, screenshot, browserEvents, automationTrace = [], automationPlan = null }) {
  const runError = error instanceof Error ? error.message : String(error);
  let latestScreenshot = screenshot;
  let latestMetadata = {
    url: targetUrl,
    title: "",
    status: response?.status() ?? null,
    visibleText: "",
    controls: [],
    browserEvents,
    automationPlan,
    automationTrace
  };

  if (page && !page.isClosed()) {
    latestScreenshot = latestScreenshot || await page.screenshot({ fullPage: true, type: "png" }).catch(() => null);
    latestMetadata = await collectPageMetadata(page, response, browserEvents, automationTrace, automationPlan).catch(() => latestMetadata);
  }

  const failureAnalysis = latestScreenshot && getOpenAIClient()
    ? await analyzeWithVision({
        title,
        prompt,
        screenshot: latestScreenshot,
        metadata: latestMetadata,
        failureMode: true
      }).catch(() => null)
    : null;

  return {
    userId,
    clientId,
    title,
    targetUrl,
    prompt,
    metadata: latestMetadata,
    analysis: failureAnalysis || {
      summary: "The run failed before the UI review could complete. The recording and captured browser errors are attached.",
      passed: false,
      confidence: 1,
      findings: [
        runError,
        ...browserEvents.map((event) => `${event.type}: ${event.message}`)
      ],
      suggestedChecks: [
        "Review the screen recording for the visible error state.",
        "Check captured console, dialog, page, and request errors."
      ]
    },
    screenshotDataUrl: latestScreenshot ? `data:image/png;base64,${latestScreenshot.toString("base64")}` : null,
    runError
  };
}

async function attachVideo(result, page, context, reportProgress) {
  if (!result) return result;
  const video = page?.video?.();
  if (!context || !video) return result;

  reportProgress("Saving screen recording");
  await context.close().catch(() => {});

  const videoPath = await video.path().catch(() => null);
  if (!videoPath) return result;

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const recordingUserId = sanitizeFileName(result.userId || "anonymous-user");
  const recordingTitle = sanitizeFileName(result.title || "ui-test-recording");
  const videoFileName = `${recordingUserId}-${recordingTitle}-${timestamp}.webm`;
  const videoStorage = await saveVideoBlob({
    sourcePath: videoPath,
    fileName: videoFileName,
    clientId: result.clientId || result.userId || "default-client"
  }).catch((error) => {
    return {
      provider: "unavailable",
      key: videoFileName,
      url: null,
      contentType: "video/webm",
      error: error instanceof Error ? error.message : String(error)
    };
  });

  return {
    ...result,
    videoFileName,
    videoStorage,
    videoUrl: videoStorage.url
  };
}

function sanitizeFileName(value) {
  return String(value)
    .trim()
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .toLowerCase() || "ui-test-recording";
}

class UiTestRunError extends Error {
  constructor(message, result) {
    super(message);
    this.name = "UiTestRunError";
    this.result = result;
  }
}

class AgentDecisionError extends Error {
  constructor(message) {
    super(message);
    this.name = "AgentDecisionError";
  }
}
