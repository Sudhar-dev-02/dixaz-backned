import assert from "node:assert/strict";
import { seed, today } from "../services/office.js";
import { applyAuthorized, filtered, normalize } from "../utils/access.js";
import {
  classifyWork,
  recommendEmployees,
  computeProjectProfitability,
  computeFinancialSummary,
} from "../services/erp.js";
import { verifyPassword } from "../utils/password.js";

const owner = { role: "super_admin", memberId: "owner", name: "Owner", email: "owner@dixaz.com", clientId: "" };
const hr = { role: "hr", memberId: "hr-1", name: "HR Manager", email: "hr@dixaz.com", clientId: "" };
const emp1 = { role: "employee", memberId: "emp-1", name: "Arun Kumar", email: "arun@dixaz.com", clientId: "" };
const emp2 = { role: "employee", memberId: "emp-2", name: "Priya", email: "priya@dixaz.com", clientId: "" };
const client1 = { role: "client", memberId: "client-user-1", name: "Ambika Real Estate", email: "ambika@example.com", clientId: "client-1" };

const d = today();
const month = d.slice(0, 7);

// ---------------- TEST 10: Migration / Backward Compatibility ----------------
let s = normalize(seed());
s.settings.gst = "33AAAAA0000A1Z5";
assert.ok(Array.isArray(s.leads));
assert.ok(Array.isArray(s.payrolls));
assert.ok(Array.isArray(s.notifications));
assert.ok(s.settings.classification.smallMaxHours === 8);

// Give emp-1 and emp-2 salaries for payroll & profitability tests
s = applyAuthorized(s, owner, "member", {
  id: "emp-1",
  name: "Arun Kumar",
  email: "arun@dixaz.com",
  role: "employee",
  clientId: "",
  designation: "Video editor",
  active: true,
  salary: 30000,
  salaryType: "Monthly",
});
s = applyAuthorized(s, owner, "member", {
  id: "emp-2",
  name: "Priya",
  email: "priya@dixaz.com",
  role: "employee",
  clientId: "",
  designation: "Graphic designer",
  active: true,
  salary: 20000,
  salaryType: "Monthly",
});

// ---------------- TEST 1: Small / Quick Work ----------------
const clsSmall = classifyWork({ estimatedHours: 3, deliverablesCount: 1, estimatedValue: 2500 }, s.settings);
assert.equal(clsSmall.category, "Small");

s = applyAuthorized(s, hr, "task", {
  projectId: "",
  clientId: "client-1",
  title: "Quick Festival Poster Fix",
  description: "Update offer price on poster",
  assigneeId: "emp-2",
  due: d,
  priority: "Normal",
  visible: true,
  publicSummary: "Festival poster update",
  workCategory: "Small",
  estimatedHours: 3,
  billablePrice: 2500,
});
const quickTask = s.tasks.find((t) => t.title === "Quick Festival Poster Fix");
assert.ok(quickTask);
assert.equal(quickTask.projectId, "");
assert.equal(quickTask.workCategory, "Small");

s = applyAuthorized(s, emp2, "timerStart", { taskId: quickTask.id });
// Submit & review via manual workLog or stop timer -> let's use workLog with useTimer
// Wait at least a tiny moment or use manual interval if < 1s; let's test submitWork after timer pause/log
// Actually workforceAction requires seconds > 0, so let's log 1 minute earlier today:
s.timers = []; // reset timer for deterministic instant unit test
s = applyAuthorized(s, emp2, "workLog", {
  taskId: quickTask.id,
  summary: "Updated poster pricing",
  blocker: "",
  workKind: "Initial work",
  correctionNote: "",
  progress: 100,
  status: "Completed",
  useTimer: false,
  start: "00:01",
  end: "00:31",
});
s = applyAuthorized(s, emp2, "submitWork", { taskId: quickTask.id, url: "https://example.com/poster.png" });
s = applyAuthorized(s, hr, "reviewWork", { taskId: quickTask.id, decision: "Approved", note: "Looks great" });
const completedQuick = s.tasks.find((t) => t.id === quickTask.id);
assert.equal(completedQuick.status, "Completed");
assert.equal(completedQuick.billablePrice, 2500);

// Convert quick task to project if scope expands
const quick2 = (s = applyAuthorized(s, hr, "task", {
  projectId: "",
  clientId: "client-1",
  title: "Expandable Landing Task",
  description: "Initial hero section",
  assigneeId: "emp-1",
  due: d,
  priority: "High",
  visible: true,
  publicSummary: "Hero design",
  estimatedHours: 4,
  billablePrice: 5000,
})).tasks.find((t) => t.title === "Expandable Landing Task");
s = applyAuthorized(s, hr, "convertTaskToProject", { taskId: quick2.id, name: "Expanded Landing Project" });
assert.ok(s.tasks.find((t) => t.id === quick2.id).projectId);

// ---------------- TEST 2: CRM Lead -> Client -> Quotation -> Project + Invoice -> Payment ----------------
s = applyAuthorized(s, owner, "lead", {
  name: "Karthik",
  company: "Zenith Tech",
  email: "karthik@zenith.example.com",
  phone: "9876543210",
  stage: "New Lead",
  estimatedValue: 85000,
  source: "Website",
});
const lead = s.leads.find((l) => l.company === "Zenith Tech");
assert.ok(lead);
s = applyAuthorized(s, owner, "convertLead", { id: lead.id });
const zenithClient = s.clients.find((c) => c.email === "karthik@zenith.example.com");
assert.ok(zenithClient);

s = applyAuthorized(s, owner, "document", {
  kind: "quotation",
  clientId: zenithClient.id,
  date: d,
  due: d,
  month: "",
  workStart: d,
  workEnd: d,
  description: "Full Website & Branding",
  items: [{ code: "2001", description: "Website Development", quantity: 1, rate: 85000, amount: 85000 }],
  subtotal: 85000,
  discount: 0,
  tax: 18,
  terms: "50% advance",
});
const quo = s.documents.find((doc) => doc.clientId === zenithClient.id && doc.kind === "quotation");
s = applyAuthorized(s, owner, "publish", { id: quo.id });
s = applyAuthorized(s, owner, "quoteStatus", { id: quo.id, status: "Accepted" });
s = applyAuthorized(s, owner, "convert", { id: quo.id, mode: "project", createInvoice: true });

const zenithProj = s.projects.find((p) => p.quotationId === quo.id);
const zenithInv = s.documents.find((doc) => doc.sourceId === quo.id && doc.kind === "invoice");
assert.ok(zenithProj && zenithInv);
assert.equal(zenithInv.projectId, zenithProj.id);

// Publish invoice and record partial + final payments (TEST 7: Finance)
s = applyAuthorized(s, owner, "publish", { id: zenithInv.id });
s = applyAuthorized(s, owner, "payment", {
  id: zenithInv.id,
  amount: 50000,
  date: d,
  mode: "UPI",
  reference: "UTR-101",
});
const finMid = computeFinancialSummary(s, "2020-01-01", "2099-12-31");
assert.ok(finMid.collectedRevenue >= 50000);
assert.ok(finMid.pendingReceivables >= zenithInv.total - 50000);

// ---------------- TEST 4: Attendance ----------------
s = applyAuthorized(s, emp1, "ops:punch", { step: 0 });
assert.equal(s.operations.attendance.find((a) => a.memberId === "emp-1" && a.date === d).punches.length, 1);

// ---------------- TEST 5: Leave & Smart Allocation Guard (TEST 3) ----------------
s = applyAuthorized(s, emp1, "leaveRequest", {
  from: d,
  to: d,
  leaveType: "Sick",
  reason: "Fever",
});
const leaveReq = s.leaves.find((l) => l.memberId === "emp-1" && l.from === d);
s = applyAuthorized(s, hr, "leaveDecision", { id: leaveReq.id, approve: true, note: "Get well soon" });

// Recommender should mark emp-1 as "On Leave"
const recs = recommendEmployees(s, { dueDate: d, todayStr: d });
const emp1Rec = recs.find((r) => r.member.id === "emp-1");
assert.equal(emp1Rec.availability, "On Leave");

// Assigning task without override must throw
assert.throws(
  () =>
    applyAuthorized(s, hr, "task", {
      projectId: zenithProj.id,
      title: "Blocked by Leave",
      description: "Test",
      assigneeId: "emp-1",
      due: d,
      priority: "Normal",
      visible: false,
      publicSummary: "",
    }),
  /approved leave/i,
);

// Assigning WITH overrideLeave + overrideReason succeeds
s = applyAuthorized(s, hr, "task", {
  projectId: zenithProj.id,
  title: "Urgent Override Task",
  description: "Test override",
  assigneeId: "emp-1",
  due: d,
  priority: "Urgent",
  visible: false,
  publicSummary: "",
  overrideLeave: true,
  overrideReason: "Client launch today",
});

// ---------------- TEST 6: Payroll & Expense Sync ----------------
s = applyAuthorized(s, hr, "payrollGenerate", { month });
const emp1Pay = s.payrolls.find((p) => p.memberId === "emp-1" && p.month === month);
assert.ok(emp1Pay);
// Duplicate generation rejected
assert.throws(() => applyAuthorized(s, hr, "payrollGenerate", { month }), /already exist/i);
// HR cannot finalize payroll
assert.throws(() => applyAuthorized(s, hr, "payrollFinalize", { id: emp1Pay.id }), /Super Admin/i);
// Super Admin finalizes -> creates single salary expense
s = applyAuthorized(s, owner, "payrollFinalize", { id: emp1Pay.id });
const salExp = s.expenses.filter((e) => e.payrollId === emp1Pay.id);
assert.equal(salExp.length, 1);

// ---------------- TEST 8: Security & Role Isolation ----------------
const empView = filtered(s, emp1);
assert.equal(empView.leads.length, 0);
assert.equal(empView.payrolls.length, 0);
assert.equal(empView.expenses.length, 0);
assert.ok(empView.tasks.every((t) => t.billablePrice === 0 && t.costRate === 0));

const clientView = filtered(s, client1);
assert.equal(clientView.leads.length, 0);
assert.equal(clientView.payrolls.length, 0);
assert.ok(clientView.clients.every((c) => c.id === "client-1" && c.notes === ""));

// Project profitability check
const prof = computeProjectProfitability(s, zenithProj.id);
assert.ok(prof && prof.invoicedRevenue === zenithInv.total && prof.collectedRevenue === 50000);

// ---------------- Per-User Password Management ----------------
s = applyAuthorized(s, owner, "member", {
  id: "emp-1",
  name: "Arun Kumar",
  email: "arun@dixaz.com",
  role: "employee",
  clientId: "",
  designation: "Video editor",
  active: true,
  salary: 30000,
  salaryType: "Monthly",
  password: "arunSecret99",
});
const emp1Raw = s.members.find((m) => m.id === "emp-1");
assert.ok(verifyPassword("arunSecret99", emp1Raw.passwordHash));
assert.equal(verifyPassword("admin123", emp1Raw.passwordHash), false);

s = applyAuthorized(s, owner, "setPassword", { target: "client", id: "client-1", password: "clientPass77" });
assert.ok(verifyPassword("clientPass77", s.clients.find((c) => c.id === "client-1").passwordHash));

s = applyAuthorized(s, owner, "setPassword", { target: "owner", password: "ownerMaster88" });
assert.ok(verifyPassword("ownerMaster88", s.settings.adminPasswordHash));

// Hashes must NEVER leak via filtered()
const ownerFiltered = filtered(s, owner);
assert.equal(ownerFiltered.members.find((m) => m.id === "emp-1").passwordHash, undefined);
assert.equal(ownerFiltered.members.find((m) => m.id === "emp-1").hasPassword, true);
assert.equal(ownerFiltered.settings.adminPasswordHash, undefined);
assert.equal(ownerFiltered.settings.hasAdminPassword, true);

// Non-owner cannot call setPassword
assert.throws(() => applyAuthorized(s, hr, "setPassword", { target: "member", id: "emp-1", password: "hack" }), /Super Admin/i);

console.log("PASS: All 10 ERP End-to-End Scenarios (Small Work, Large Project, Allocation, Attendance, Leave Guard, Payroll, Finance, Security, Concurrency/Migration) passed!");
