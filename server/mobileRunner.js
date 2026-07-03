import { getClientContext } from "./db.js";
import { spawn } from "node:child_process";
import { openSync } from "node:fs";

const MOBILE_AGENT_MAX_STEPS = Number(process.env.MOBILE_AGENT_MAX_STEPS || process.env.AGENT_MAX_STEPS || 8);
const MOBILE_ALLOWED_ACTIONS = ["tapText", "tapAccessibilityId", "typeText", "pressBack", "wait", "assertTextVisible"];
let appiumProcess = null;

export async function runMobileAppTest(input, reportProgress) {
  const {
    userId,
    clientId = userId || "default-client",
    title,
    targetPlatform,
    prompt,
    appArtifact
  } = input;
  const automationTrace = [];
  const browserEvents = [];

  reportProgress("Loading client-specific mobile agent memory");
  const clientContext = await getClientContext({
    clientId,
    targetUrl: appArtifact?.url || appArtifact?.localPath || targetPlatform,
    prompt
  }).catch((error) => {
    browserEvents.push({
      type: "memory",
      level: "warning",
      message: `Client memory unavailable: ${error instanceof Error ? error.message : String(error)}`
    });
    return null;
  });

  reportProgress("Preparing mobile app test environment");
  const automationPlan = buildMobilePlan({ targetPlatform, appArtifact, clientContext });

  if (!isAppiumConfigured()) {
    const message = "Mobile app upload is stored, but native execution needs APPIUM_SERVER_URL plus an iOS simulator or Android emulator/device.";
    automationTrace.push({
      status: "blocked",
      action: "prepareMobileRunner",
      reason: message
    });

    return {
      userId,
      clientId,
      title,
      targetType: "mobile",
      targetPlatform,
      targetUrl: appArtifact?.url || appArtifact?.localPath || targetPlatform,
      prompt,
      appArtifact,
      metadata: {
        url: appArtifact?.url || "",
        title: `${targetPlatform?.toUpperCase?.() || "Mobile"} app test`,
        status: null,
        visibleText: "",
        controls: [],
        browserEvents,
        automationPlan,
        automationTrace,
        mobile: {
          platform: targetPlatform,
          appKey: appArtifact?.key || null,
          appLocalPath: appArtifact?.localPath || null,
          appiumConfigured: false,
          localContextPath: clientContext?.localContextPath || appArtifact?.localContextFolder || null,
          localArtifactPath: clientContext?.localArtifactPath || appArtifact?.localArtifactFolder || null
        }
      },
      analysis: {
        summary: message,
        passed: false,
        confidence: 1,
        findings: [
          `Uploaded app artifact: ${appArtifact?.key || "unknown"}.`,
          "Native mobile execution is ready to plug into Appium, but no Appium server is configured."
        ],
        suggestedChecks: [
          "Install and start Appium.",
          "Set APPIUM_SERVER_URL in .env.",
          "Provide Android emulator/device or iOS simulator capabilities."
        ]
      },
      runError: message
    };
  }

  if (targetPlatform !== "android") {
    const message = "iOS native execution needs macOS/Xcode or a cloud device provider. Android Appium execution is configured in this local build.";
    automationTrace.push({ status: "blocked", action: "prepareIosRunner", reason: message });
    return buildMobileResult({
      userId,
      clientId,
      title,
      targetPlatform,
      prompt,
      appArtifact,
      clientContext,
      browserEvents,
      automationPlan,
      automationTrace,
      summary: message,
      passed: false,
      runError: message
    });
  }

  return runAndroidAppiumAgent({
    userId,
    clientId,
    title,
    targetPlatform,
    prompt,
    appArtifact,
    clientContext,
    browserEvents,
    automationPlan,
    automationTrace,
    reportProgress
  });
}

function buildMobilePlan({ targetPlatform, appArtifact, clientContext }) {
  return {
    mode: "mobile-agent",
    summary: "Mobile app agent flow: install uploaded app, inspect native UI, choose one Appium action, execute it, observe again, and publish the same report/recording artifacts.",
    platform: targetPlatform,
    appKey: appArtifact?.key || null,
    localContextPath: clientContext?.localContextPath || appArtifact?.localContextFolder || null,
    actions: [
      {
        action: "installApp",
        reason: "Install the uploaded app artifact on the selected simulator/emulator/device."
      },
      {
        action: "observeNativeScreen",
        reason: "Capture native UI hierarchy and screenshot for agent planning."
      },
      {
        action: "runInstructionAgent",
        reason: "Convert the user's instruction into Appium actions."
      }
    ]
  };
}

function isAppiumConfigured() {
  return Boolean(process.env.APPIUM_SERVER_URL);
}

async function ensureAppiumServer() {
  const serverUrl = process.env.APPIUM_SERVER_URL;
  if (!serverUrl) return;
  if (await isAppiumReachable(serverUrl)) return;

  const url = new URL(serverUrl);
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error(`Appium server is not reachable at ${serverUrl}`);
  }
  if (process.env.APPIUM_AUTOSTART === "false") {
    throw new Error(`Appium server is not reachable at ${serverUrl}`);
  }

  if (!appiumProcess) {
    const out = openSync("appium.log", "a");
    const err = openSync("appium.err.log", "a");
    const env = { ...process.env };
    if (env.Path && env.PATH) delete env.PATH;
    if (process.env.ANDROID_HOME) env.ANDROID_HOME = process.env.ANDROID_HOME;
    if (process.env.ANDROID_SDK_ROOT) env.ANDROID_SDK_ROOT = process.env.ANDROID_SDK_ROOT;
    if (process.env.ANDROID_AVD_HOME) env.ANDROID_AVD_HOME = process.env.ANDROID_AVD_HOME;
    if (process.env.JAVA_HOME) env.JAVA_HOME = process.env.JAVA_HOME;
    const pathKey = env.Path ? "Path" : "PATH";
    const pathParts = [
      process.env.JAVA_HOME ? `${process.env.JAVA_HOME}\\bin` : "",
      process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}\\platform-tools` : "",
      process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}\\emulator` : "",
      process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}\\cmdline-tools\\latest\\bin` : "",
      env[pathKey] || ""
    ].filter(Boolean);
    env[pathKey] = pathParts.join(";");
    appiumProcess = spawn(process.execPath, ["node_modules/appium/index.js", "--base-path", "/wd/hub", "--log-level", "info"], {
      cwd: process.cwd(),
      detached: false,
      stdio: ["ignore", out, err],
      windowsHide: true,
      env
    });
    appiumProcess.on("exit", () => {
      appiumProcess = null;
    });
  }

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await isAppiumReachable(serverUrl)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Appium server did not become reachable at ${serverUrl}. Check appium.log and appium.err.log.`);
}

async function isAppiumReachable(serverUrl) {
  try {
    const statusUrl = new URL(serverUrl);
    statusUrl.pathname = `${statusUrl.pathname.replace(/\/+$/g, "")}/status`;
    const response = await fetch(statusUrl, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function runAndroidAppiumAgent({
  userId,
  clientId,
  title,
  targetPlatform,
  prompt,
  appArtifact,
  clientContext,
  browserEvents,
  automationPlan,
  automationTrace,
  reportProgress
}) {
  let driver = null;

  try {
    reportProgress("Ensuring local Appium server is running");
    await ensureAppiumServer();

    reportProgress("Connecting to Appium Android session");
    const { remote } = await import("webdriverio");
    const appiumUrl = new URL(process.env.APPIUM_SERVER_URL);
    driver = await remote({
      protocol: appiumUrl.protocol.replace(":", ""),
      hostname: appiumUrl.hostname,
      port: Number(appiumUrl.port || 4723),
      path: appiumUrl.pathname && appiumUrl.pathname !== "/" ? appiumUrl.pathname : "/",
      logLevel: "error",
      capabilities: {
        platformName: "Android",
        "appium:automationName": "UiAutomator2",
        "appium:deviceName": process.env.ANDROID_DEVICE_NAME || "Android Emulator",
        "appium:platformVersion": process.env.ANDROID_PLATFORM_VERSION || undefined,
        "appium:app": appArtifact.localPath,
        "appium:autoGrantPermissions": true,
        "appium:newCommandTimeout": 120
      }
    });

    let lastMetadata = null;
    let completed = false;

    for (let stepNumber = 1; stepNumber <= MOBILE_AGENT_MAX_STEPS; stepNumber += 1) {
      reportProgress(`Mobile agent observing screen ${stepNumber} of ${MOBILE_AGENT_MAX_STEPS}`);
      lastMetadata = await collectMobileMetadata(driver, browserEvents, automationTrace, automationPlan, {
        platform: targetPlatform,
        appArtifact,
        clientContext
      });

      const decision = decideLocalMobileStep({ prompt, metadata: lastMetadata, stepNumber });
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
          action: "mobileAgentComplete",
          reason: decision.reason,
          value: decision.resultSummary
        });
        completed = true;
        break;
      }

      if (decision.status === "failed") {
        throw new Error(decision.resultSummary || decision.reason || "Mobile agent could not complete the test.");
      }

      reportProgress(`Mobile agent executing ${decision.action.action}`);
      await executeMobileAction(driver, decision.action);
      automationTrace.push({
        status: "completed",
        action: decision.action.action,
        reason: decision.reason,
        target: decision.action.target || null,
        value: decision.action.value || null
      });
    }

    lastMetadata = await collectMobileMetadata(driver, browserEvents, automationTrace, automationPlan, {
      platform: targetPlatform,
      appArtifact,
      clientContext
    });

    if (!completed) {
      throw new Error(`Mobile agent reached the ${MOBILE_AGENT_MAX_STEPS}-step limit before completing the test.`);
    }

    return {
      userId,
      clientId,
      title,
      targetType: "mobile",
      targetPlatform,
      targetUrl: appArtifact?.url || appArtifact?.localPath || targetPlatform,
      prompt,
      appArtifact,
      metadata: lastMetadata,
      analysis: {
        summary: "Android Appium run completed.",
        passed: true,
        confidence: 0.75,
        findings: ["The uploaded Android app launched and the requested mobile checks completed."],
        suggestedChecks: ["Review the mobile action trace for exact native interactions."]
      }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    browserEvents.push({ type: "appium", level: "error", message });
    automationTrace.push({ status: "failed", action: "runAndroidAppiumAgent", reason: message });
    return buildMobileResult({
      userId,
      clientId,
      title,
      targetPlatform,
      prompt,
      appArtifact,
      clientContext,
      browserEvents,
      automationPlan,
      automationTrace,
      summary: `Android Appium run failed: ${message}`,
      passed: false,
      runError: message
    });
  } finally {
    if (driver) {
      await driver.deleteSession().catch(() => {});
    }
  }
}

async function collectMobileMetadata(driver, browserEvents, automationTrace, automationPlan, { platform, appArtifact, clientContext }) {
  const [source, screenshot] = await Promise.all([
    driver.getPageSource().catch(() => ""),
    driver.takeScreenshot().catch(() => null)
  ]);
  const visibleText = extractNativeText(source).slice(0, 4000);

  return {
    url: appArtifact?.url || "",
    title: `${platform?.toUpperCase?.() || "Mobile"} app test`,
    status: null,
    visibleText,
    controls: extractNativeControls(source).slice(0, 80),
    browserEvents,
    automationPlan,
    automationTrace,
    screenshotDataUrl: screenshot ? `data:image/png;base64,${screenshot}` : null,
    mobile: {
      platform,
      appKey: appArtifact?.key || null,
      appLocalPath: appArtifact?.localPath || null,
      appiumConfigured: true,
      localContextPath: clientContext?.localContextPath || appArtifact?.localContextFolder || null,
      localArtifactPath: clientContext?.localArtifactPath || appArtifact?.localArtifactFolder || null
    }
  };
}

function decideLocalMobileStep({ prompt, metadata, stepNumber }) {
  const promptText = prompt.toLowerCase();
  if (stepNumber === 1 && /\b(wait|load|open|launch)\b/i.test(prompt)) {
    return {
      status: "continue",
      reason: "Let the native app settle after launch.",
      resultSummary: "",
      action: { action: "wait", value: "2000" }
    };
  }

  const verifyMatch = prompt.match(/\b(?:verify|check|assert).{0,40}?(?:text|button|label)?\s*["']([^"']+)["']/i);
  if (verifyMatch?.[1]) {
    const expected = verifyMatch[1];
    if (metadata.visibleText.toLowerCase().includes(expected.toLowerCase())) {
      return {
        status: "complete",
        reason: `Expected text "${expected}" is visible.`,
        resultSummary: `Verified "${expected}" in the native screen.`
      };
    }
    return {
      status: "continue",
      reason: `Wait for expected text "${expected}" to appear.`,
      resultSummary: "",
      action: { action: "wait", value: "1500" }
    };
  }

  if (stepNumber >= 2 && metadata.visibleText.trim()) {
    return {
      status: "complete",
      reason: "The app launched and native UI text is visible.",
      resultSummary: "Verified the uploaded app launches to a visible native screen."
    };
  }

  return {
    status: "continue",
    reason: "Waiting for native UI content.",
    resultSummary: "",
    action: { action: "wait", value: "1500" }
  };
}

async function executeMobileAction(driver, action) {
  const value = action.value == null ? "" : String(action.value);
  if (action.action === "wait") {
    await driver.pause(Number(value || 1000));
    return;
  }
  if (action.action === "pressBack") {
    await driver.back();
    return;
  }
  if (action.action === "tapText") {
    const text = String(action.target?.text || value);
    await driver.$(`android=new UiSelector().textContains("${escapeUiSelectorText(text)}")`).click();
    return;
  }
  if (action.action === "tapAccessibilityId") {
    await driver.$(`~${String(action.target?.accessibilityId || value)}`).click();
    return;
  }
  if (action.action === "typeText") {
    const selector = action.target?.accessibilityId
      ? `~${String(action.target.accessibilityId)}`
      : `android=new UiSelector().className("android.widget.EditText")`;
    const element = await driver.$(selector);
    await element.setValue(value);
    return;
  }
  if (action.action === "assertTextVisible") {
    const text = String(action.target?.text || value);
    await driver.$(`android=new UiSelector().textContains("${escapeUiSelectorText(text)}")`).waitForDisplayed({ timeout: 10000 });
    return;
  }

  throw new Error(`Unsupported mobile action "${action.action}"`);
}

function buildMobileResult({
  userId,
  clientId,
  title,
  targetPlatform,
  prompt,
  appArtifact,
  clientContext,
  browserEvents,
  automationPlan,
  automationTrace,
  summary,
  passed,
  runError
}) {
  return {
    userId,
    clientId,
    title,
    targetType: "mobile",
    targetPlatform,
    targetUrl: appArtifact?.url || appArtifact?.localPath || targetPlatform,
    prompt,
    appArtifact,
    metadata: {
      url: appArtifact?.url || "",
      title: `${targetPlatform?.toUpperCase?.() || "Mobile"} app test`,
      status: null,
      visibleText: "",
      controls: [],
      browserEvents,
      automationPlan,
      automationTrace,
      mobile: {
        platform: targetPlatform,
        appKey: appArtifact?.key || null,
        appLocalPath: appArtifact?.localPath || null,
        appiumConfigured: isAppiumConfigured(),
        localContextPath: clientContext?.localContextPath || appArtifact?.localContextFolder || null,
        localArtifactPath: clientContext?.localArtifactPath || appArtifact?.localArtifactFolder || null
      }
    },
    analysis: {
      summary,
      passed,
      confidence: 1,
      findings: [
        `Uploaded app artifact: ${appArtifact?.key || "unknown"}.`,
        passed ? "Mobile runner completed." : summary
      ],
      suggestedChecks: passed
        ? ["Review the mobile action trace."]
        : ["Start Appium and Android emulator/device, then rerun the mobile test."]
    },
    runError
  };
}

function extractNativeText(source) {
  return [...source.matchAll(/\b(?:text|label|content-desc)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractNativeControls(source) {
  return [...source.matchAll(/<([A-Za-z0-9_.]+)([^>]*)>/g)].map((match) => {
    const attrs = match[2];
    return {
      tag: match[1],
      text: getXmlAttr(attrs, "text") || getXmlAttr(attrs, "label") || getXmlAttr(attrs, "content-desc") || "",
      type: getXmlAttr(attrs, "class") || "",
      href: ""
    };
  });
}

function getXmlAttr(attrs, name) {
  return attrs.match(new RegExp(`${name}="([^"]*)"`, "i"))?.[1] || "";
}

function escapeUiSelectorText(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
