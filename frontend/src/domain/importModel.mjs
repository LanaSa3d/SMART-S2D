export function parsePastedRequirements(text) {
  return buildCandidateResult(splitRequirementText(text), "Paste", "Pasted text");
}

export function parseTxtRequirements(text, sourceName = "requirements.txt") {
  return buildCandidateResult(splitRequirementText(text), "TXT", sourceName);
}

export function parseXmlRequirements(xmlText, sourceName = "requirements.xml") {
  const text = String(xmlText ?? "").trim();
  if (!text) return { candidates: [], warnings: ["The XML file is empty."] };

  const statements = extractXmlElements(text, "formal_statement");
  if (!statements.length) statements.push(...extractXmlElements(text, "statement"));
  if (!statements.length) statements.push(...extractXmlElements(text, "description"));
  if (!statements.length) statements.push(...extractXmlElements(text, "requirement"));

  if (!statements.length) {
    return { candidates: [], warnings: ["No requirement statements were found in the XML file."] };
  }

  return buildCandidateResult(statements, "XML", sourceName);
}

export function parseCsvRequirements(csvText, sourceName = "requirements.csv") {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    return { candidates: [], warnings: ["CSV import did not contain requirement rows."] };
  }

  const headers = rows[0].map((header) => normalizeHeader(header));
  const titleIndex = headers.indexOf("title");
  const statementIndex = headers.findIndex((header) =>
    ["statement", "requirement", "description", "formal_statement"].includes(header),
  );

  if (statementIndex === -1) {
    return {
      candidates: [],
      warnings: ["CSV import requires a statement, requirement, or description column."],
    };
  }

  const statements = rows.slice(1).map((row) => {
    const rawText = row[statementIndex]?.trim() ?? "";
    const title = titleIndex >= 0 ? row[titleIndex]?.trim() : "";
    return { rawText, title };
  });

  return {
    candidates: statements
      .filter((item) => item.rawText)
      .map((item, index) => createCandidate(item.rawText, "CSV", sourceName, index, item.title)),
    warnings: [],
  };
}

export function parseDocxRequirements(documentText = "", sourceName = "requirements.docx") {
  const statements = splitRequirementText(documentText).filter(isRequirementStatement);
  return statements.length
    ? buildCandidateResult(statements, "DOCX", sourceName)
    : { candidates: [], warnings: ["No readable requirement statements were found in the DOCX file."] };
}

function buildCandidateResult(statements, sourceType, sourceName) {
  return {
    candidates: statements.map((statement, index) =>
      createCandidate(statement, sourceType, sourceName, index),
    ),
    warnings: [],
  };
}

function createCandidate(rawText, sourceType, sourceName, index, title = "") {
  return {
    tempId: `CAND-${String(index + 1).padStart(3, "0")}`,
    title: title || deriveTitle(rawText),
    rawText,
    sourceType,
    sourceName,
  };
}

function splitRequirementText(text) {
  return String(text ?? "")
    .split(/\r?\n|(?<=[.!?])\s+(?=(?:The|This|A|An)\s+)/i)
    .map((line) => line.replace(/^\s*(?:\d+[\).\s-]+|[-*]\s+)/, "").trim())
    .filter(Boolean);
}

function isRequirementStatement(value) {
  const text = String(value ?? "").trim();
  if (text.length < 12) return false;
  return /\b(?:shall|should|must)\b/i.test(text)
    || /^(?:REQ[-\s:]?\d+|FR[-\s:]?\d+|NFR[-\s:]?\d+)\b/i.test(text)
    || /^as\s+(?:a|an)\s+.+?\s+i\s+(?:want|need)\s+to\b/i.test(text);
}

function extractXmlElements(text, tagName) {
  const values = [];
  const pattern = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  for (const match of text.matchAll(pattern)) {
    const value = decodeXml(stripXmlTags(match[1])).trim();
    if (value && !values.includes(value)) values.push(value);
  }
  return values;
}

function deriveTitle(rawText) {
  const cleaned = rawText
    .replace(/^the\s+software\s+(shall|should|must)\s+/i, "")
    .replace(/\.$/, "")
    .trim();
  return cleaned ? sentenceCase(cleaned.split(/\s+/).slice(0, 5).join(" ")) : "Imported requirement";
}

function sentenceCase(value) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function parseCsvRows(csvText) {
  return String(csvText ?? "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(",").map((cell) => cell.trim().replace(/^"|"$/g, "")));
}

function normalizeHeader(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, "_");
}

function stripXmlTags(value) {
  return String(value ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

function decodeXml(value) {
  return String(value ?? "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}
