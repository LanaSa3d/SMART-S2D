import { suggestSmartCategory } from "./smartRules.mjs";
import { getDefaultTemplateValues, SOFTWARE_CATEGORY_TEMPLATES } from "./workflowModel.mjs";

const HELP_TOPICS = [
  { terms: ["software requirement type"], answer: "Software requirement type is the SMART category that describes what the requirement concerns: Function for behavior, Data for stored or processed data, User Interface for screens and interactions, or Technical Interface for APIs and system connections." },
  { terms: ["requirement type"], answer: "Requirement type classifies the requirement as Function, Data, User Interface, or Technical Interface so it uses the correct SMART subject and template." },
  { terms: ["actor", "mean"], answer: "The actor is the person, role, or external system that interacts with the software, such as a customer, analyst, administrator, or payment service." },
  { terms: ["action", "mean"], answer: "The action is the clear behavior the software must perform, such as verify credentials, search requirements, display a dashboard, or store data." },
  { terms: ["software", "name", "mean"], answer: "The software name is the name of the system the requirement belongs to, such as SMART-S2D or Student Portal. It is used at the beginning of the formal requirement." },
  { terms: ["software name"], answer: "Software name identifies the system that must satisfy the requirement, such as SMART-S2D or Student Portal. It appears at the beginning of the formal statement." },
  { terms: ["obligation"], answer: "Obligation shows the required strength of the statement. 'Shall' means mandatory, 'should' means recommended, and 'may' means optional. SMART-S2D normally uses 'shall' for an approved requirement." },
  { terms: ["relation verb"], answer: "The relation verb connects the software to the requirement subject. For example, 'ensure' means the software guarantees the stated function or condition, while 'require' states a necessary capability." },
  { terms: ["generic subject"], answer: "The generic subject is the broad SMART software category: Function, Data, User Interface, or Technical Interface. For user authentication, the generic subject is Function." },
  { terms: ["specific subject name"], answer: "The specific subject name is a short label for the exact capability being described, such as 'user authentication', 'requirement search', or 'project dashboard'." },
  { terms: ["specific subject statement"], answer: "The specific subject statement describes the precise action or behavior the software must perform. It should use clear, testable wording, such as 'verify user credentials against authorized records'." },
  { terms: ["specific subject model"], answer: "The specific subject model names the rule, method, structure, or constraint governing the behavior, such as 'role-based access control model' or 'search and filtering model'." },
  { terms: ["priority"], answer: "Priority indicates implementation importance. High is urgent or essential, Medium is important but not immediate, and Low can be scheduled later." },
  { terms: ["status"], answer: "Status shows the requirement's workflow stage: Draft, Need Review, Approved, or Rejected. New requirements normally begin as Draft." },
  { terms: ["source type"], answer: "Source type records how the requirement entered SMART-S2D: Form editor, Text editor, XML import, or DOCX import. It is set automatically from the method you selected." },
  { terms: ["notes"], answer: "Notes contain optional supporting context, assumptions, decisions, or reminders that help reviewers understand the requirement but are not part of its formal statement." },
  { terms: ["company", "join", "invite"], answer: "Open Workspace, choose Join with code, and enter the six-digit invite code supplied by a company administrator." },
  { terms: ["create", "requirement", "template"], answer: "Open a project, choose SMART Requirement Template, complete the required fields, review the generated statement, then save it." },
  { terms: ["search", "filter", "find"], answer: "Open Search and combine a keyword with subject, priority, status, source, or validation filters. Matching requirements update immediately." },
  { terms: ["export", "report", "xml", "docx"], answer: "Open Reports, select XML or DOCX, choose the project or specific requirements, then select Export." },
  { terms: ["taxonomy", "category", "classify"], answer: "SMART-S2D classifies software requirements as Function, Data, User Interface, or Technical Interface requirements. The suggestion must still be reviewed by the analyst." },
];

export function buildRequirementDraft(input, sourceType = "Paste") {
  const raw = String(input ?? "").trim();
  const suggestion = suggestSmartCategory(raw);
  const category = SOFTWARE_CATEGORY_TEMPLATES[suggestion.subject] ? suggestion.subject : "Functional requirements";
  const defaults = getDefaultTemplateValues(category);
  const obligation = raw.match(/\b(shall|should|must)\b/i)?.[1]?.toLowerCase() ?? defaults.obligation;
  const actionText = raw
    .replace(/^\s*(?:the\s+)?(?:["'][^"']+["']\s+)?(?:software|system|application)\s+(?:shall|should|must)\s+/i, "")
    .replace(/[.;]+$/, "")
    .trim();
  const statement = normalizeRequirementAction(actionText || raw);

  return {
    category,
    values: {
      ...defaults,
      softwareName: extractSoftwareName(raw),
      obligation,
      specificSubjectName: deriveSubjectName(statement),
      specificSubjectStatement: statement,
      specificSubjectModel: inferSubjectModel(category, statement),
      sourceType,
    },
    suggestion,
  };
}

export function getAssistantQuestion(values) {
  if (!String(values?.softwareName ?? "").trim()) {
    return { field: "softwareName", question: "What is the name of the software or system this requirement is for?" };
  }
  return null;
}

export function answerAssistantQuestion(question) {
  const normalized = String(question ?? "").toLowerCase();
  const matched = HELP_TOPICS
    .map((topic) => ({ ...topic, score: topic.terms.filter((term) => normalized.includes(term)).length }))
    .sort((left, right) => right.score - left.score)[0];
  if (matched?.score) return { answer: matched.answer, grounded: true };
  return { answer: "I do not have a verified answer for that question. Please check Help & Contact or contact the SMART-S2D support team.", grounded: false };
}

export function getMissingTemplateFields(values) {
  const required = [
    ["softwareName", "Software name"], ["obligation", "Obligation"], ["relationVerb", "Relation verb"],
    ["genericSubject", "Generic subject"], ["specificSubjectName", "Specific subject name"],
    ["specificSubjectStatement", "Specific subject statement"], ["specificSubjectModel", "Specific subject model"],
  ];
  return required.filter(([key]) => !String(values?.[key] ?? "").trim()).map(([, label]) => label);
}

function deriveSubjectName(statement) {
  const text = String(statement ?? "");
  if (/authenticat|credential|login/i.test(text)) return "user authentication";
  if (/search|filter|find/i.test(text)) {
    if (/requirement|specification/i.test(text)) return "requirement search and filtering";
    if (/product|item|catalog/i.test(text)) return "product search and filtering";
    return "search and filtering";
  }
  if (/(?:requirement|specification).*(?:status|state)|(?:status|state).*(?:requirement|specification)/i.test(text)) return "requirement status display";
  if (/dashboard/i.test(text)) return "dashboard presentation";
  if (/import/i.test(text)) return "requirement import";
  if (/export|report/i.test(text)) return "requirement reporting and export";
  if (/(?:create|update|edit|delete|manage).*requirement/i.test(text)) return "requirement management";
  return text
    .replace(/^(allow|enable|provide|display|store|retrieve|verify|authenticate|manage|create|update|delete|export|import)\s+/i, "")
    .split(/\b(?:to|using|through|according|with|for|by)\b/i)[0]
    .replace(/^(?:the|a|an)\s+/i, "")
    .split(/\s+/).filter(Boolean).slice(0, 5).join(" ") || "software capability";
}

function normalizeRequirementAction(statement) {
  return String(statement ?? "")
    .replace(/^(?:the\s+)?(.+?)\s+(?:needs?|wants?)\s+to\s+/i, "allow $1 to ")
    .replace(/^(?:the\s+)?(.+?)\s+(?:can|should be able to)\s+/i, "allow $1 to ")
    .replace(/\bin the search bar\b/i, "using the search bar")
    .replace(/\s+/g, " ")
    .trim();
}

function inferSubjectModel(category, statement) {
  const text = String(statement ?? "").toLowerCase();
  if (/authenticat|credential|login|permission|access/.test(text)) return "role-based access control model";
  if (/search|filter|find|retrieve/.test(text)) return "search and filtering model";
  if (category === "Data requirements") return "structured data management model";
  if (category === "User interface requirements") return "guided user interaction model";
  if (category === "Technical interface requirements") return "secure system integration model";
  return "business-rule processing model";
}

function extractSoftwareName(text) {
  const quoted = text.match(/["']([^"']+)["']\s+(?:software|system|application)\b/i)?.[1]
    ?? text.match(/(?:for|in)\s+["']([^"']+)["']/i)?.[1];
  if (quoted) return quoted.trim();
  const named = text.match(/\b([A-Z][A-Za-z0-9-]*(?:\s+[A-Z][A-Za-z0-9-]*){0,3})\s+(?:software|system|application)\b/);
  const candidate = named?.[1]?.trim() ?? "";
  return /^(the|this|a|an)$/i.test(candidate) ? "" : candidate;
}
