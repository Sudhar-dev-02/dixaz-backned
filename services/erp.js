/**
 * Centralized DIXAZ ERP Business Engine
 * Shared by backend (validation, automation, payroll, notifications) and frontend (dashboards, recommendations, reports).
 */

export const DEFAULT_CLASSIFICATION_RULES = {
  smallMaxHours: 8,
  smallMaxDeliverables: 2,
  smallMaxValue: 15000,
  mediumMaxHours: 40,
  mediumMaxDeliverables: 6,
  mediumMaxValue: 75000,
  autoAllocate: false,
  approvalDiscountThreshold: 20,
};

export function getClassificationRules(settings) {
  return {
    ...DEFAULT_CLASSIFICATION_RULES,
    ...(settings?.classification || {}),
  };
}

/**
 * Classifies incoming work into "Small", "Medium", or "Large" using configurable thresholds.
 */
export function classifyWork(input = {}, settings = {}) {
  const rules = getClassificationRules(settings);
  const hours = Number(input.estimatedHours) || 0;
  const deliverables = Number(input.deliverablesCount ?? input.deliverables?.length) || 1;
  const value = Number(input.estimatedValue ?? input.billablePrice ?? input.budget) || 0;
  const employees = Number(input.employeesRequired) || 1;
  const milestones = Number(input.milestonesCount ?? input.milestones?.length) || 0;
  const recurring = Boolean(input.recurring);

  const reasons = [];
  let category = "Small";

  if (
    recurring ||
    milestones > 1 ||
    employees > 2 ||
    hours > rules.mediumMaxHours ||
    deliverables > rules.mediumMaxDeliverables ||
    value > rules.mediumMaxValue
  ) {
    category = "Large";
    if (recurring) reasons.push("Recurring contract");
    if (milestones > 1) reasons.push(`${milestones} milestones`);
    if (employees > 2) reasons.push(`${employees} team members`);
    if (hours > rules.mediumMaxHours) reasons.push(`${hours}h > ${rules.mediumMaxHours}h`);
    if (value > rules.mediumMaxValue) reasons.push(`Value ₹${value} > ₹${rules.mediumMaxValue}`);
  } else if (
    employees > 1 ||
    hours > rules.smallMaxHours ||
    deliverables > rules.smallMaxDeliverables ||
    value > rules.smallMaxValue
  ) {
    category = "Medium";
    if (employees > 1) reasons.push(`${employees} team members`);
    if (hours > rules.smallMaxHours) reasons.push(`${hours}h > ${rules.smallMaxHours}h`);
    if (deliverables > rules.smallMaxDeliverables) reasons.push(`${deliverables} deliverables`);
    if (value > rules.smallMaxValue) reasons.push(`Value ₹${value} > ₹${rules.smallMaxValue}`);
  } else {
    reasons.push("Single-owner quick task within small thresholds");
  }

  return {
    category,
    reasons: reasons.join(" · "),
    suggestedWorkflow:
      category === "Small"
        ? "Direct quick task — assign directly to one employee without creating a project"
        : category === "Medium"
          ? "Mini project / work group — split into tasks with deadlines & review"
          : "Major project — proposal, quotation, milestones, team & client review",
  };
}

/**
 * Checks if an employee has an approved leave overlapping [startDate, endDate].
 */
export function findOverlappingLeave(leaves = [], memberId, startDate, endDate) {
  if (!memberId || !startDate) return null;
  const end = endDate || startDate;
  return (
    leaves.find(
      (l) =>
        l.memberId === memberId &&
        l.status === "Approved" &&
        startDate <= l.to &&
        end >= l.from,
    ) || null
  );
}

/**
 * Smart Employee Allocation Engine:
 * Evaluates active employees by skill/designation match, active workload, attendance today, and approved leaves.
 */
export function recommendEmployees(state, criteria = {}) {
  const {
    serviceId = "",
    startDate = "",
    dueDate = "",
    estimatedHours = 0,
    keywords = "",
    todayStr = new Date().toISOString().slice(0, 10),
  } = criteria;

  const targetStart = startDate || dueDate || todayStr;
  const targetEnd = dueDate || startDate || todayStr;
  const service = (state.services || []).find((s) => s.id === serviceId);
  const searchTerms = `${keywords} ${service?.name || ""} ${service?.description || ""}`
    .toLowerCase()
    .split(/[\s,./-]+/)
    .filter((w) => w.length > 2);

  const activeMembers = (state.members || []).filter(
    (m) => m.role === "employee" && m.active,
  );

  return activeMembers
    .map((m) => {
      const myTasks = (state.tasks || []).filter(
        (t) =>
          t.assigneeId === m.id &&
          !["Completed", "Cancelled", "Approved"].includes(t.status),
      );
      const activeTasks = myTasks.length;
      const pendingHours = myTasks.reduce(
        (sum, t) => sum + Math.max(0, (Number(t.estimatedHours) || 4) - (Number(t.actualHours) || 0)),
        0,
      );

      const leave = findOverlappingLeave(state.leaves || [], m.id, targetStart, targetEnd);
      const att = (state.operations?.attendance || []).find(
        (a) => a.memberId === m.id && a.date === todayStr,
      );
      const punchCount = att?.punches?.length || 0;
      const attendanceStatus =
        punchCount === 0
          ? "Not punched in"
          : punchCount === 1 || punchCount === 3
            ? "Working"
            : punchCount === 2
              ? "On lunch"
              : "Finished";

      const skillPool = [
        m.designation || "",
        m.department || "",
        ...(Array.isArray(m.skills) ? m.skills : []),
      ]
        .join(" ")
        .toLowerCase();

      const skillHits = searchTerms.filter((term) => skillPool.includes(term)).length;
      const skillMatch = searchTerms.length > 0 && skillHits > 0;

      let availability = "Available";
      if (leave) availability = "On Leave";
      else if (activeTasks >= 5 || pendingHours + (Number(estimatedHours) || 0) > 40)
        availability = "Overloaded";
      else if (activeTasks >= 3 || pendingHours > 20) availability = "Busy";

      let score = 100;
      if (leave) score -= 80;
      if (availability === "Overloaded") score -= 40;
      else if (availability === "Busy") score -= 15;
      if (skillMatch) score += 25 + skillHits * 5;
      if (attendanceStatus === "Working") score += 10;
      score -= activeTasks * 5;

      return {
        member: m,
        availability,
        attendanceStatus,
        activeTasks,
        pendingHours: Math.round(pendingHours * 10) / 10,
        skillMatch,
        leave,
        score,
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Deduplicated notification emitter for backend state mutations.
 */
export function pushNotification(state, notif) {
  state.notifications ??= [];
  const key = notif.eventKey || "";
  if (key && state.notifications.some((n) => n.eventKey === key)) return;
  state.notifications.push({
    id: crypto.randomUUID(),
    title: notif.title,
    message: notif.message || "",
    category: notif.category || "general",
    targetRole: notif.targetRole || "",
    targetMemberId: notif.targetMemberId || "",
    targetClientId: notif.targetClientId || "",
    linkTab: notif.linkTab || "",
    entityId: notif.entityId || "",
    eventKey: key,
    readBy: [],
    createdAt: new Date().toISOString(),
  });
  if (state.notifications.length > 300) {
    state.notifications = state.notifications.slice(-300);
  }
}

/**
 * Generates automatic follow-up suggestions from Leads, Sent Quotations, and Overdue Invoices.
 */
export function suggestedFollowups(state, todayStr) {
  const suggestions = [];
  const openFollowups = (state.followups || []).filter((f) => !f.done);

  for (const l of state.leads || []) {
    if (["New Lead", "Contacted", "Requirement Collected"].includes(l.stage) && l.clientId) {
      if (!openFollowups.some((f) => f.clientId === l.clientId)) {
        suggestions.push({
          id: `sug-lead-${l.id}`,
          type: "Lead",
          clientId: l.clientId,
          clientName: l.company || l.name,
          reason: `Lead "${l.name}" is in ${l.stage} stage`,
          suggestedDate: l.nextFollowUpDate || todayStr,
        });
      }
    }
  }

  for (const d of state.documents || []) {
    if (d.kind === "quotation" && d.status === "Sent") {
      const hasFollowup = openFollowups.some((f) => f.clientId === d.clientId);
      if (!hasFollowup) {
        suggestions.push({
          id: `sug-quo-${d.id}`,
          type: "Quotation",
          clientId: d.clientId,
          clientName: d.client?.name || "Client",
          reason: `Quotation ${d.number} awaiting client response`,
          suggestedDate: todayStr,
        });
      }
    }
    if (d.kind === "invoice" && d.status !== "Draft") {
      const paidAmt = (d.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const bal = Math.max(0, (Number(d.total) || 0) - paidAmt);
      if (bal > 0 && d.due && d.due < todayStr) {
        const hasFollowup = openFollowups.some((f) => f.clientId === d.clientId);
        if (!hasFollowup) {
          suggestions.push({
            id: `sug-inv-${d.id}`,
            type: "Overdue Invoice",
            clientId: d.clientId,
            clientName: d.client?.name || "Client",
            reason: `Overdue invoice ${d.number} (balance ₹${bal.toLocaleString("en-IN")})`,
            suggestedDate: todayStr,
          });
        }
      }
    }
  }

  return suggestions;
}

/**
 * Computes Project Profitability:
 * Project Revenue (invoiced/collected) - Direct Project Expenses - Allocated Employee Labour Cost.
 */
export function computeProjectProfitability(state, projectId) {
  const project = (state.projects || []).find((p) => p.id === projectId);
  if (!project) return null;

  const projectDocs = (state.documents || []).filter(
    (d) => d.kind === "invoice" && d.status !== "Draft" && d.projectId === projectId,
  );
  const invoicedRevenue = projectDocs.reduce((s, d) => s + (Number(d.total) || 0), 0);
  const collectedRevenue = projectDocs.reduce(
    (s, d) => s + (d.payments || []).reduce((ps, p) => ps + (Number(p.amount) || 0), 0),
    0,
  );

  const directExpenses = (state.expenses || [])
    .filter((e) => e.kind === "project" && e.projectId === projectId)
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const projectTasks = (state.tasks || []).filter((t) => t.projectId === projectId);
  const taskIds = new Set(projectTasks.map((t) => t.id));
  const labourCost = (state.updates || [])
    .filter((u) => taskIds.has(u.taskId))
    .reduce((s, u) => {
      const m = (state.members || []).find((x) => x.id === u.memberId);
      const rate = Number(m?.hourlyRate) || 0;
      return s + (Number(u.hours) || 0) * rate;
    }, 0);

  const totalHours = (state.updates || [])
    .filter((u) => taskIds.has(u.taskId))
    .reduce((s, u) => s + (Number(u.hours) || 0), 0);

  const contribution = invoicedRevenue - directExpenses - Math.round(labourCost);

  return {
    projectId,
    contractValue: Number(project.contractValue || project.budget) || 0,
    invoicedRevenue,
    collectedRevenue,
    directExpenses,
    labourCost: Math.round(labourCost),
    totalHours: Math.round(totalHours * 10) / 10,
    contribution,
  };
}

/**
 * Calculates a monthly payroll draft for an employee using salary, hourlyRate, verified attendance, and leaves.
 */
export function calculatePayrollDraft(state, member, month) {
  const baseSalary = Number(member.salary) || 0;
  const salaryType = member.salaryType || "Monthly";
  const hourlyRate = Number(member.hourlyRate) || (baseSalary ? Math.round(baseSalary / 200) : 0);

  const monthAtt = (state.operations?.attendance || []).filter(
    (a) => a.memberId === member.id && a.date.startsWith(month),
  );
  const daysPresent = new Set(monthAtt.map((a) => a.date)).size;
  const workedHours = (state.updates || [])
    .filter((u) => u.memberId === member.id && u.date.startsWith(month))
    .reduce((s, u) => s + (Number(u.hours) || 0), 0);

  const approvedLeaves = (state.leaves || []).filter(
    (l) =>
      l.memberId === member.id &&
      l.status === "Approved" &&
      (l.from.startsWith(month) || l.to.startsWith(month)),
  );

  let unpaidLeaveDays = 0;
  let paidLeaveDays = 0;
  for (const l of approvedLeaves) {
    const start = new Date(Math.max(Date.parse(l.from), Date.parse(month + "-01")));
    const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
    const end = new Date(Math.min(Date.parse(l.to), monthEnd.getTime()));
    const days = Math.max(0, Math.round((end - start) / 86400000) + 1);
    if (l.leaveType === "Unpaid") unpaidLeaveDays += days;
    else paidLeaveDays += days;
  }

  const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const perDayRate = baseSalary ? baseSalary / daysInMonth : 0;
  const unpaidDeduction = Math.round(unpaidLeaveDays * perDayRate);

  const grossPay =
    salaryType === "Hourly"
      ? Math.round(workedHours * hourlyRate)
      : baseSalary;

  const netPay = Math.max(0, grossPay - unpaidDeduction);

  return {
    memberId: member.id,
    memberName: member.name,
    employeeCode: member.employeeCode || "",
    month,
    salaryType,
    baseSalary,
    hourlyRate,
    daysPresent,
    workedHours: Math.round(workedHours * 10) / 10,
    paidLeaveDays,
    unpaidLeaveDays,
    grossPay,
    overtimeAmount: 0,
    bonuses: 0,
    reimbursements: 0,
    deductions: unpaidDeduction,
    advances: 0,
    netPay,
    status: "Draft",
  };
}

/**
 * Computes consistent financial metrics over [startDate, endDate].
 * Never counts quotations as revenue, never double-counts invoice + payment,
 * and avoids double-counting payroll + salary expenses.
 */
export function computeFinancialSummary(state, startDate = "2020-01-01", endDate = "2099-12-31") {
  const inRange = (d) => (!d ? false : d >= startDate && d <= endDate);

  const docs = state.documents || [];
  const quotations = docs.filter((d) => d.kind === "quotation" && inRange(d.date));
  const quotationPipelineValue = quotations
    .filter((d) => d.status === "Sent" || d.status === "Accepted")
    .reduce((s, d) => s + (Number(d.total) || 0), 0);

  const publishedInvoices = docs.filter((d) => d.kind === "invoice" && d.status !== "Draft");
  const periodInvoices = publishedInvoices.filter((d) => inRange(d.date));
  const totalInvoiced = periodInvoices.reduce((s, d) => s + (Number(d.total) || 0), 0);

  const allPayments = publishedInvoices.flatMap((d) =>
    (d.payments || []).map((p) => ({ ...p, docId: d.id, clientId: d.clientId })),
  );
  const collectedRevenue = allPayments
    .filter((p) => inRange(p.date))
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);

  const pendingReceivables = publishedInvoices.reduce((s, d) => {
    const paid = (d.payments || []).reduce((ps, p) => ps + (Number(p.amount) || 0), 0);
    return s + Math.max(0, (Number(d.total) || 0) - paid);
  }, 0);

  const todayStr = new Date().toISOString().slice(0, 10);
  const overdueInvoices = publishedInvoices.filter((d) => {
    const paid = (d.payments || []).reduce((ps, p) => ps + (Number(p.amount) || 0), 0);
    return (Number(d.total) || 0) - paid > 0 && d.due && d.due < todayStr;
  });

  const expenses = (state.expenses || []).filter((e) => inRange(e.date));
  const salaryExpenses = expenses
    .filter((e) => e.kind === "salary")
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const projectExpenses = expenses
    .filter((e) => e.kind === "project")
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const operationalExpenses = expenses
    .filter((e) => e.kind === "operational" || !["salary", "project"].includes(e.kind))
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const totalExpenses = salaryExpenses + projectExpenses + operationalExpenses;
  const grossProfit = totalInvoiced - projectExpenses;
  const netProfit = collectedRevenue - totalExpenses;

  const contractValue = (state.projects || [])
    .filter((p) => p.status !== "Cancelled")
    .reduce((s, p) => s + (Number(p.contractValue || p.budget) || 0), 0);

  return {
    quotationPipelineValue,
    contractValue,
    totalInvoiced,
    collectedRevenue,
    pendingReceivables,
    overdueCount: overdueInvoices.length,
    overdueAmount: overdueInvoices.reduce((s, d) => {
      const paid = (d.payments || []).reduce((ps, p) => ps + (Number(p.amount) || 0), 0);
      return s + Math.max(0, (Number(d.total) || 0) - paid);
    }, 0),
    salaryExpenses,
    projectExpenses,
    operationalExpenses,
    totalExpenses,
    grossProfit,
    netProfit,
  };
}
