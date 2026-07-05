import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const outDir = path.resolve("docs");
const xlsxPath = path.join(outDir, "ui-automation-hld.xlsx");
const drawioPath = path.join(outDir, "ui-automation-hld.drawio");
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let c = index;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

const sheets = [
  {
    name: "Overview",
    rows: [
      ["Area", "Current State"],
      ["Application", "Prompt-driven UI automation platform for web and mobile app test runs"],
      ["Frontend", "React/Vite single page app with Runs, Recordings, and Reports views"],
      ["Backend", "Express API with in-memory JobQueue and one worker concurrency"],
      ["Web Execution", "Playwright Chromium, screen recording, screenshots, OpenAI planning/review, local YouTube deterministic flow"],
      ["Mobile Execution", "APK/AAB/IPA upload support, local client artifact storage, Appium Android runner boundary, iOS blocked locally unless macOS/cloud device provider"],
      ["Client Memory", "Postgres client_profiles, client_memories, run_summaries plus local artifacts/clients/<client-id>/context"],
      ["Recording Storage", "Local per-client videos now, optional S3-compatible upload via env vars"],
      ["Model Routing", "Cheap planning/review models by default; stronger failure model for failed runs"]
    ]
  },
  {
    name: "Components",
    rows: [
      ["Component", "File/Endpoint", "Responsibility", "Notes"],
      ["React UI", "src/main.jsx", "Collect run inputs, upload apps, render runs/recordings/reports", "Supports Web, Android, iOS modes"],
      ["Express API", "server/index.js", "Expose health/jobs/events/mobile-jobs/artifact routes", "Multipart parser for mobile app uploads"],
      ["Job Queue", "server/queue.js", "Queue and process jobs with progress updates", "In-memory, concurrency 1"],
      ["Web Runner", "server/testRunner.js", "Playwright web execution and AI agent loop", "Routes mobile jobs to mobileRunner"],
      ["Mobile Runner", "server/mobileRunner.js", "Appium Android execution path and iOS blocker", "Autostarts Appium if localhost URL configured"],
      ["Database Layer", "server/db.js", "Postgres migrations, client context retrieval, run summary persistence", "Auto-creates DB when possible"],
      ["Blob Storage", "server/blobStorage.js", "Local per-client uploads/videos and optional S3 upload", "artifacts/clients/<client-id>/..."],
      ["OpenAI", "API", "Plan next actions and review screenshots/failures", "OPENAI_* model env vars"],
      ["Appium", "APPIUM_SERVER_URL", "Native Android automation via UiAutomator2", "Needs Android SDK/emulator/device"]
    ]
  },
  {
    name: "Web Flow",
    rows: [
      ["Step", "Actor", "Action", "Output"],
      ["1", "User", "Select Web, enter Client ID, User ID, title, Target URL, prompt", "Form state"],
      ["2", "Frontend", "POST /api/jobs", "Queued job"],
      ["3", "JobQueue", "Run worker runUiTest", "Progress events over /api/events"],
      ["4", "Web Runner", "Launch Playwright Chromium with video recording", "Browser context + page"],
      ["5", "Web Runner", "Open target URL and collect initial screenshot/metadata", "Page state"],
      ["6", "DB", "Load client profile, relevant memories, recent summaries", "Compact client context"],
      ["7", "Agent", "OpenAI decides one action at a time", "click/fill/press/wait/assert action"],
      ["8", "Playwright", "Execute action and observe again", "automationTrace"],
      ["9", "Runner", "Stop when complete/fail/max steps", "Final screenshot and metadata"],
      ["10", "OpenAI/Local", "Review result or diagnose failure", "analysis"],
      ["11", "Blob Storage", "Save recording under client video folder", "videoUrl/videoStorage"],
      ["12", "DB + Local Context", "Save summary/memory and context snapshot", "run_summaries, client_memories, client-context.json"],
      ["13", "Frontend", "Render Reports and Recordings", "User-visible results"]
    ]
  },
  {
    name: "Mobile Flow",
    rows: [
      ["Step", "Actor", "Action", "Output"],
      ["1", "User", "Select Android or iOS, upload app, enter instruction", "FormData"],
      ["2", "Frontend", "POST /api/mobile-jobs", "Multipart upload"],
      ["3", "Backend", "Validate platform and extension", "Accepted APK/AAB/IPA/APP/ZIP"],
      ["4", "Blob Storage", "Save app under artifacts/clients/<client-id>/apps", "appArtifact"],
      ["5", "JobQueue", "Route targetType=mobile to mobileRunner", "Mobile job progress"],
      ["6", "Mobile Runner", "Load client context and build mobile plan", "automationPlan"],
      ["7", "Android Path", "Ensure Appium server, connect WebdriverIO UiAutomator2", "Native session when SDK/device ready"],
      ["8", "Android Agent", "Observe page source/screenshot and execute supported native actions", "tapText/typeText/wait/assert trace"],
      ["9", "iOS Path", "Return blocker unless macOS/Xcode or cloud provider configured", "Report with setup finding"],
      ["10", "DB + Local Context", "Persist run summary and app artifact knowledge", "client memory"],
      ["11", "Frontend", "Render same report surface", "Mobile result/failure details"]
    ]
  },
  {
    name: "Data Storage",
    rows: [
      ["Data", "Location", "Purpose", "Published to Git?"],
      ["Environment secrets", ".env", "OpenAI key, DB URL, S3/Appium config", "No, ignored"],
      ["Example config", ".env.example", "Safe placeholders for setup", "Yes"],
      ["Client profile", "Postgres client_profiles", "Client name, base URL, local context path", "No DB data in Git"],
      ["Client memories", "Postgres client_memories", "Relevant success/failure memories", "No DB data in Git"],
      ["Run summaries", "Postgres run_summaries", "Compact historical context", "No DB data in Git"],
      ["Local context", "artifacts/clients/<client-id>/context", "client-context.json and README", "No, ignored"],
      ["Uploaded apps", "artifacts/clients/<client-id>/apps", "Mobile app binaries", "No, ignored"],
      ["Recordings", "artifacts/clients/<client-id>/videos", "Run videos", "No, ignored"],
      ["Android SDK/JDK", "android-sdk, tools/jdk17", "Local mobile runtime", "No, ignored"],
      ["Source code", "server, src, scripts, package files", "Application implementation", "Yes"]
    ]
  },
  {
    name: "Risks Next",
    rows: [
      ["Risk/Gap", "Impact", "Recommended Next Step"],
      ["JobQueue is in-memory", "Jobs disappear on server restart", "Move queue/jobs to Postgres or Redis"],
      ["No auth currently enforced", "Anyone with local access can run jobs", "Add auth/session and per-client authorization"],
      ["Mobile iOS local unsupported on Windows", "iOS tests blocked locally", "Use macOS runner or BrowserStack/Sauce/LambdaTest"],
      ["Android emulator boot can be slow/flaky", "Mobile runs may timeout", "Add emulator health manager and boot retry strategy"],
      ["Agent has limited native mobile actions", "Complex mobile flows need more tools", "Add OpenAI-driven mobile decisioning plus selector healing"],
      ["No full Playwright trace zip", "Debugging web failures relies on screenshot/video/logs", "Enable trace artifacts per run"],
      ["Local artifact storage only by default", "Not production durable", "Configure S3/blob storage and signed URLs"],
      ["Relevant memory uses lexical scoring", "May miss semantically similar memories", "Add embeddings/vector search later"]
    ]
  }
];

await mkdir(outDir, { recursive: true });
await writeFile(xlsxPath, createXlsx(sheets));
await writeFile(drawioPath, createDrawio(), "utf8");

console.log(`Created ${xlsxPath}`);
console.log(`Created ${drawioPath}`);

function createXlsx(workbookSheets) {
  const files = new Map();
  files.set("[Content_Types].xml", contentTypes(workbookSheets));
  files.set("_rels/.rels", rootRels());
  files.set("xl/workbook.xml", workbookXml(workbookSheets));
  files.set("xl/_rels/workbook.xml.rels", workbookRels(workbookSheets));
  files.set("xl/styles.xml", stylesXml());
  workbookSheets.forEach((sheet, index) => {
    files.set(`xl/worksheets/sheet${index + 1}.xml`, worksheetXml(sheet.rows));
  });
  return zipStore(files);
}

function contentTypes(workbookSheets) {
  const sheetOverrides = workbookSheets
    .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheetOverrides}</Types>`;
}

function rootRels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
}

function workbookXml(workbookSheets) {
  const sheetNodes = workbookSheets
    .map((sheet, index) => `<sheet name="${xml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNodes}</sheets></workbook>`;
}

function workbookRels(workbookSheets) {
  const rels = workbookSheets
    .map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}<Relationship Id="rId${workbookSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
}

function stylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2F0D9"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

function worksheetXml(rows) {
  const colCount = Math.max(...rows.map((row) => row.length));
  const cols = Array.from({ length: colCount }, (_, index) => `<col min="${index + 1}" max="${index + 1}" width="${index === 0 ? 24 : 44}" customWidth="1"/>`).join("");
  const rowNodes = rows
    .map((row, rowIndex) => {
      const cells = row.map((value, colIndex) => {
        const ref = `${columnName(colIndex + 1)}${rowIndex + 1}`;
        const style = rowIndex === 0 ? ' s="1"' : "";
        return `<c r="${ref}" t="inlineStr"${style}><is><t>${xml(value)}</t></is></c>`;
      }).join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData>${rowNodes}</sheetData></worksheet>`;
}

function columnName(index) {
  let name = "";
  while (index > 0) {
    const modulo = (index - 1) % 26;
    name = String.fromCharCode(65 + modulo) + name;
    index = Math.floor((index - modulo) / 26);
  }
  return name;
}

function createDrawio() {
  const cells = [];
  const addVertex = (id, value, x, y, w, h, style = "rounded=1;whiteSpace=wrap;html=1;fillColor=#e2f0d9;strokeColor=#82b366;") => {
    cells.push(`<mxCell id="${id}" value="${xml(value)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`);
  };
  const addEdge = (id, source, target, label = "") => {
    cells.push(`<mxCell id="${id}" value="${xml(label)}" style="edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;endArrow=block;endFill=1;strokeColor=#666666;" edge="1" parent="1" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry"/></mxCell>`);
  };

  addVertex("ui", "React UI<br/>Runs / Recordings / Reports<br/>Web + Android + iOS inputs", 40, 180, 210, 90, "rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;");
  addVertex("api", "Express API<br/>/api/jobs<br/>/api/mobile-jobs<br/>/api/events", 320, 175, 210, 100);
  addVertex("queue", "JobQueue<br/>In-memory queue<br/>concurrency=1", 610, 185, 190, 80);
  addVertex("router", "runUiTest Router<br/>targetType web/mobile", 880, 185, 190, 80);
  addVertex("web", "Web Runner<br/>Playwright Chromium<br/>video + screenshot", 820, 50, 230, 90, "rounded=1;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;");
  addVertex("mobile", "Mobile Runner<br/>App upload + Appium Android<br/>iOS macOS/cloud blocker", 820, 320, 250, 100, "rounded=1;whiteSpace=wrap;html=1;fillColor=#f8cecc;strokeColor=#b85450;");
  addVertex("openai", "OpenAI<br/>planning/review/failure models", 1130, 45, 210, 80, "rounded=1;whiteSpace=wrap;html=1;fillColor=#e1d5e7;strokeColor=#9673a6;");
  addVertex("appium", "Appium + Android SDK<br/>UiAutomator2<br/>emulator/device", 1130, 330, 220, 90, "rounded=1;whiteSpace=wrap;html=1;fillColor=#f8cecc;strokeColor=#b85450;");
  addVertex("db", "Postgres<br/>client_profiles<br/>client_memories<br/>run_summaries", 610, 20, 220, 100, "rounded=1;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;");
  addVertex("artifacts", "Local/S3 Artifacts<br/>artifacts/clients/&lt;client-id&gt;<br/>apps/context/videos/reports", 600, 345, 250, 110, "rounded=1;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;");
  addVertex("report", "Result Payload<br/>analysis + metadata<br/>automationPlan + trace<br/>videoUrl/screenshot", 1140, 185, 220, 100, "rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;");

  addEdge("e1", "ui", "api", "submit run/upload");
  addEdge("e2", "api", "queue", "enqueue");
  addEdge("e3", "queue", "router", "worker");
  addEdge("e4", "router", "web", "web");
  addEdge("e5", "router", "mobile", "mobile");
  addEdge("e6", "web", "openai", "observe/decide/review");
  addEdge("e7", "mobile", "appium", "native session");
  addEdge("e8", "router", "db", "load/save context");
  addEdge("e9", "web", "artifacts", "recording");
  addEdge("e10", "mobile", "artifacts", "app upload/context");
  addEdge("e11", "web", "report", "final state");
  addEdge("e12", "mobile", "report", "final state");
  addEdge("e13", "report", "api", "job result");
  addEdge("e14", "api", "ui", "SSE + fetch");

  return `<mxfile host="app.diagrams.net" modified="2026-07-06T00:00:00.000Z" agent="Codex" version="24.7.17"><diagram id="ui-automation-hld" name="UI Automation HLD"><mxGraphModel dx="1440" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1400" pageHeight="900" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join("")}</root></mxGraphModel></diagram></mxfile>`;
}

function xml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function zipStore(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, content] of files.entries()) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const nameBuffer = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}
