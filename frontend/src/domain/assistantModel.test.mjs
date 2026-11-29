import assert from "node:assert/strict";
import test from "node:test";
import { answerAssistantQuestion, buildRequirementDraft, getAssistantQuestion, getMissingTemplateFields } from "./assistantModel.mjs";

test("generalizes free text into an editable SMART draft", () => {
  const draft = buildRequirementDraft("The software shall display a project dashboard for analysts.");
  assert.equal(draft.category, "User interface requirements");
  assert.equal(draft.values.obligation, "shall");
  assert.equal(draft.values.sourceType, "Paste");
  assert.match(draft.values.specificSubjectStatement, /display a project dashboard/i);
  assert.deepEqual(getMissingTemplateFields(draft.values), ["Software name"]);
  assert.equal(getAssistantQuestion(draft.values).field, "softwareName");
});

test("extracts a named software product before asking for remaining context", () => {
  const draft = buildRequirementDraft('The "Student Portal" software shall allow students to search courses.');
  assert.equal(draft.values.softwareName, "Student Portal");
  assert.equal(getAssistantQuestion(draft.values), null);
});

test("infers the model when the requirement provides enough context", () => {
  const draft = buildRequirementDraft("The software shall verify user credentials against authorized records.");
  assert.equal(draft.values.specificSubjectName, "user authentication");
  assert.equal(draft.values.specificSubjectModel, "role-based access control model");
});

test("creates concise capability names instead of copying sentence fragments", () => {
  assert.equal(buildRequirementDraft("Display the status of requirements to analysts.").values.specificSubjectName, "requirement status display");
  assert.equal(buildRequirementDraft("Users can search requirements by status.").values.specificSubjectName, "requirement search and filtering");
});

test("removes actor and modal wording from commerce capability names", () => {
  const draft = buildRequirementDraft("The customer shall be able to add products in the shopping cart.");
  assert.equal(draft.values.specificSubjectName, "shopping cart management");
  assert.equal(draft.values.specificSubjectStatement, "allow customer to add products in the shopping cart");
  assert.equal(draft.values.specificSubjectModel, "shopping cart transaction model");
});

test("creates semantic names across common and unfamiliar topics", () => {
  const examples = [
    ["Administrators can reset forgotten passwords.", "password recovery"],
    ["Managers shall create and update projects.", "project management"],
    ["The system shall generate monthly sales reports.", "report generation"],
    ["Users can upload identity documents.", "file upload"],
    ["The software shall send appointment reminders.", "appointment reminders delivery"],
    ["Analysts can calculate the project completion percentage.", "project completion percentage calculation"],
  ];
  for (const [statement, expected] of examples) {
    assert.equal(buildRequirementDraft(statement).values.specificSubjectName, expected, statement);
  }
});

test("rewrites an informal user need as a clear software action", () => {
  const draft = buildRequirementDraft("The customer can search in the search bar.");
  assert.equal(draft.values.specificSubjectStatement, "allow customer to search using the search bar");
});

test("answers supported product questions and redirects unknown questions", () => {
  assert.equal(answerAssistantQuestion("How do I export a report?").grounded, true);
  assert.equal(answerAssistantQuestion("What is tomorrow's weather?").grounded, false);
});

test("explains every requirement form concept", () => {
  for (const field of [
    "software requirement type", "software name", "obligation", "relation verb", "generic subject",
    "specific subject name", "specific subject statement", "specific subject model", "priority", "status",
    "source type", "notes", "actor", "action",
  ]) {
    const response = answerAssistantQuestion(`What is ${field}?`);
    assert.equal(response.grounded, true, field);
    assert.ok(response.answer.length > 30, field);
  }
});
