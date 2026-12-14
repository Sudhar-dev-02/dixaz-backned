import { operationsAction, opsView, blankOps, appendMessage } from "../services/operations.js";
import { workforceAction } from "../services/workforce.js";
import { z } from "zod";
import { blank, apply, today } from "../services/office.js";
import { defaultServices } from "./catalogue.js";
import {
  DEFAULT_CLASSIFICATION_RULES,
  findOverlappingLeave,
  pushNotification,
  calculatePayrollDraft,
} from "../services/erp.js";
import { hashPassword } from "./password.js";

export function normalize(s) {
  const v = {
    ...blank(),
    ...s,
    requests: s.requests || [],
    services: s.services ?? defaultServices(),
    assets: s.assets || [],
    members: s.members || [],
    projects: s.projects || [],
    tasks: s.tasks || [],
    updates: s.updates || [],
    expenses: s.expenses || [],
    leads: s.leads || [],
    payrolls: s.payrolls || [],
    notifications: s.notifications || [],
    settings: {
      ...blank().settings,
      ...(s.settings || {}),
      classification: {
        ...DEFAULT_CLASSIFICATION_RULES,
        ...(s.settings?.classification || {}),
      },
    },
  };
  v.employeeSeq = Math.max(
    s.employeeSeq || 0,
    ...v.members.map((m) =>
      Number(m.employeeCode?.match(/^DIXAZ(\d+)$/)?.[1] || 0),
    ),
  );
  v.members = v.members.map((m) => {
    const salary = Number(m.salary) || 0;
    const salaryType = m.salaryType || "Monthly";
    const hourlyRate =
      Number(m.hourlyRate) ||
      (salary ? Math.round(salary / (salaryType === "Hourly" ? 1 : 200)) : 0);
    return {
      ...m,
      employeeCode:
        m.employeeCode ||
        (m.role !== "client"
          ? "DIXAZ" + String(++v.employeeSeq).padStart(5, "0")
          : undefined),
      salary,
      salaryType,
      hourlyRate,
      phone: m.phone || "",
      joiningDate: m.joiningDate || "",
    };
  });
  const used = new Set(v.services.map((x) => x.code).filter(Boolean));
  let next = 2001;
  v.services = v.services.map((x) => {
    if (x.code) return x;
    while (used.has(String(next))) next++;
    const code = String(next++);
    used.add(code);
    return { ...x, code };
  });
  v.clientSeq = Math.max(
    s.clientSeq || 0,
    ...v.clients.map((c) => Number(c.regNo?.match(/^DX-CL-(\d+)$/)?.[1] || 0)),
  );
  v.clients = v.clients.map((c) => ({
    ...c,
    onboardingDate: c.onboardingDate || "",
    whatsapp: c.whatsapp || "",
    serviceIds: c.serviceIds || [],
    regNo: c.regNo || "DX-CL-" + String(++v.clientSeq).padStart(5, "0"),
  }));
  v.tasks = v.tasks.map((t) => {
    const loggedHours = Math.round(
      v.updates
        .filter((u) => u.taskId === t.id)
        .reduce((n, u) => n + (Number(u.hours) || 0), 0) * 100,
    ) / 100;
    return {
      ...t,
      history: t.history || [],
      referenceUrl: t.referenceUrl || "",
      status: t.status === "To do" ? "Pending" : t.status,
      workCategory: t.workCategory || (t.projectId ? "Medium" : "Small"),
      clientId: t.clientId || "",
      estimatedHours: Number(t.estimatedHours) || 0,
      actualHours: Number(t.actualHours) || loggedHours,
      billable: t.billable !== false,
      billablePrice: Number(t.billablePrice) || 0,
      costRate: Number(t.costRate) || 0,
      deliverables: t.deliverables || [],
      assignmentHistory: t.assignmentHistory || [],
      revisionCount: Number(t.revisionCount) || 0,
    };
  });
  v.projects = (v.projects || []).map((p) => {
    const pTasks = v.tasks.filter((t) => t.projectId === p.id);
    const milestones = p.milestones || [];
    const computedProgress = pTasks.length
      ? Math.round(
          pTasks.reduce((sum, t) => sum + (t.progress || 0), 0) / pTasks.length,
        )
      : milestones.length
        ? Math.round(
            (milestones.filter((m) => m.status === "Completed").length / milestones.length) * 100,
          )
        : (p.progress || 0);
    const allDone = pTasks.length > 0 && pTasks.every((t) => t.status === "Completed");
    const computedStatus = allDone
      ? "Completed"
      : (p.status || (p.due && p.due < today() ? "Delayed" : "Active"));
    return {
      ...p,
      status: computedStatus,
      budget: Number(p.budget) || 0,
      contractValue: Number(p.contractValue || p.budget) || 0,
      quotationId: p.quotationId || "",
      salesLeadId: p.salesLeadId || "",
      projectManagerId: p.projectManagerId || "",
      teamIds: p.teamIds || [],
      serviceIds: p.serviceIds || [],
      milestones,
      recurring: Boolean(p.recurring),
      progress: computedProgress,
    };
  });
  v.documents = (v.documents || []).map((d) => ({
    ...d,
    projectId: d.projectId || "",
    salesLeadId: d.salesLeadId || "",
  }));
  v.expenses = (v.expenses || []).map((e) => ({
    id: e.id || crypto.randomUUID(),
    category: e.category || "General",
    kind: e.kind || "operational",
    projectId: e.projectId || "",
    memberId: e.memberId || "",
    amount: Number(e.amount) || 0,
    date: e.date || today(),
    paymentMode: e.paymentMode || "Bank transfer",
    reference: e.reference || "",
    notes: e.notes || "",
  }));
  return v;
}

export function actorFor(s, user, owner) {
  if (user.userId === owner)
    return {
      role: "super_admin",
      memberId: "owner",
      name: user.displayName,
      email: user.email,
      clientId: "",
    };
  const m = s.members.find(
    (x) =>
      x.active &&
      (x.userId
        ? x.userId === user.userId
        : x.email.toLowerCase() === user.email.toLowerCase()),
  );
  if (
    !m ||
    !["hr", "employee", "client"].includes(m.role) ||
    (m.role === "client" &&
      !s.clients.some((c) => c.id === m.clientId && c.active))
  ) {
    const directClient = s.clients?.find(
      (c) =>
        c.active &&
        user.email &&
        c.email.toLowerCase() === user.email.toLowerCase(),
    );
    if (directClient) {
      return {
        role: "client",
        memberId: "client-" + directClient.id,
        name: directClient.name,
        email: directClient.email,
        clientId: directClient.id,
      };
    }
    return null;
  }
  return {
    role: m.role,
    memberId: m.id,
    name: m.name,
    email: m.email,
    clientId: m.clientId,
  };
}

export function filtered(s, a) {
  const stripMemberSecret = (m) => {
    const { passwordHash, ...rest } = m;
    return { ...rest, hasPassword: Boolean(passwordHash) };
  };
  const stripClientSecret = (c) => {
    const { passwordHash, ...rest } = c;
    return { ...rest, hasPassword: Boolean(passwordHash) };
  };
  const stripSettingsSecret = (st) => {
    const { adminPasswordHash, ...rest } = st || {};
    return { ...rest, hasAdminPassword: Boolean(adminPasswordHash) };
  };
  if (a.role === "super_admin") {
    return {
      ...s,
      members: (s.members || []).map(stripMemberSecret),
      clients: (s.clients || []).map(stripClientSecret),
      settings: stripSettingsSecret(s.settings),
    };
  }
  const v = blank();
  v.operations = opsView(s.operations || blankOps(), a);
  v.services = [];
  v.assets = s.assets.filter((x) => canReadAsset(s, a, x));
  v.settings = {
    ...v.settings,
    name: s.settings.name,
    address: "",
    email: "",
    phone: "",
    gst: "",
    payment: "",
    terms: "",
  };
  const safeMember = (m) => ({
    ...stripMemberSecret(m),
    userId: undefined,
  });
  const roleNotifs = (role, memberId, clientId) =>
    (s.notifications || []).filter(
      (n) =>
        (!n.targetRole && !n.targetMemberId && !n.targetClientId) ||
        (n.targetRole && n.targetRole === role) ||
        (n.targetMemberId && n.targetMemberId === memberId) ||
        (n.targetClientId && n.targetClientId === clientId),
    );
  if (a.role === "hr") {
    Object.assign(v, {
      services: s.services,
      clients: s.clients,
      leads: s.leads || [],
      packages: s.packages,
      documents: s.documents,
      followups: s.followups,
      expenses: s.expenses || [],
      payrolls: s.payrolls || [],
      notifications: roleNotifs("hr", a.memberId, ""),
      settings: s.settings,
      requests: s.requests.filter((r) => r.requestedBy === a.memberId),
    });
    v.members = s.members
      .filter((m) => m.role === "employee" || m.id === a.memberId)
      .map(safeMember);
    v.projects = s.projects;
    v.tasks = s.tasks;
    v.updates = s.updates;
    v.leaves = s.leaves;
    v.timers = s.timers;
    v.readNotices = { [a.memberId]: s.readNotices?.[a.memberId] || [] };
    return v;
  }
  if (a.role === "employee") {
    v.services = s.services.map((svc) => ({
      ...svc,
      price: null,
      offerPrice: null,
      offerName: "",
      offerStart: "",
      offerEnd: "",
      history: [],
    }));
    v.members = s.members.filter((m) => m.id === a.memberId).map(safeMember);
    v.tasks = s.tasks
      .filter((t) => t.assigneeId === a.memberId)
      .map((t) => ({
        ...t,
        billablePrice: 0,
        costRate: 0,
        clientName: s.clients.find((c) => c.id === t.clientId)?.name || "",
      }));
    v.projects = s.projects
      .filter((p) => v.tasks.some((t) => t.projectId === p.id))
      .map((p) => ({
        ...p,
        clientId: "",
        description: "",
        budget: 0,
        contractValue: 0,
        clientName: s.clients.find((c) => c.id === p.clientId)?.name || "",
      }));
    v.updates = s.updates.filter((u) => u.memberId === a.memberId);
    v.leaves = (s.leaves || []).filter((l) => l.memberId === a.memberId);
    v.timers = (s.timers || []).filter((t) => t.memberId === a.memberId);
    v.readNotices = { [a.memberId]: s.readNotices?.[a.memberId] || [] };
    v.notifications = roleNotifs("employee", a.memberId, "");
    return v;
  }
  const c = s.clients.find((c) => c.id === a.clientId);
  if (!c) return v;
  v.clients = [{ ...c, notes: "" }];
  v.services = s.services
    .filter((svc) => c.serviceIds?.includes(svc.id))
    .map((svc) => ({
      ...svc,
      description: "",
      price: null,
      offerPrice: null,
      offerName: "",
      offerStart: "",
      offerEnd: "",
      history: [],
    }));
  v.packages = s.packages.filter((p) => p.id === c.packageId);
  v.projects = s.projects
    .filter((p) => p.clientId === c.id && p.visible)
    .map((p) => ({ ...p, budget: 0 }));
  v.tasks = s.tasks
    .filter(
      (t) =>
        t.visible &&
        (t.clientId === c.id || v.projects.some((p) => p.id === t.projectId)),
    )
    .map((t) => ({
      ...t,
      description: "",
      assigneeId: "",
      referenceUrl: "",
      history: [],
      submissionUrl: "",
      reviewState: undefined,
      billablePrice: 0,
      costRate: 0,
    }));
  v.documents = s.documents
    .filter((d) => d.clientId === c.id && d.status !== "Draft")
    .map((d) => ({
      ...d,
      client: { ...d.client, notes: "" },
      payments: d.payments.map((p) => ({ ...p, reference: "" })),
    }));
  v.notifications = roleNotifs("client", "", c.id);
  return v;
}

const text = z.string().trim().max(5000);
const id = z.string().max(100);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
    "Invalid date",
  );
const statuses = [
  "Pending",
  "In progress",
  "Blocked",
  "Review",
  "Completed",
];

export function applyAuthorized(s, a, action, p) {
  const v = structuredClone(s);
  const manager = a.role === "super_admin" || a.role === "hr";
  const operation = operationsAction(v, a, action, p);
  if (operation) return operation;
  const workforce = workforceAction(v, a, action, p);
  if (workforce) {
    if (action === "reviewWork") {
      const t = v.tasks.find((t) => t.id === p.taskId);
      if (t)
        appendMessage(
          v,
          a,
          t.assigneeId,
          t.title + ": " + p.decision + ". " + (p.note || ""),
          t.id,
        );
    }
    return workforce;
  }
  if (action === "requestDecision") {
    if (a.role !== "super_admin")
      throw new Error("Only the owner can approve requests");
    const x = z.object({ id, approve: z.boolean(), note: text }).parse(p);
    const request = v.requests.find((r) => r.id === x.id);
    if (!request || request.status !== "Pending")
      throw new Error("Request already reviewed or unavailable");
    if (x.approve) {
      const current =
        request.action === "client" || request.action === "removeClient"
          ? v.clients.find((c) => c.id === request.payload.id)
          : v.members.find((m) => m.id === request.payload.id);
      if (JSON.stringify(current || null) !== request.before)
        throw new Error(
          "Record changed since request. Reject it and ask HR to submit again.",
        );
      const result = applyAuthorized(v, a, request.action, request.payload);
      const r = result.requests.find((r) => r.id === x.id);
      Object.assign(r, {
        status: "Approved",
        reviewedAt: new Date().toISOString(),
        reviewedBy: a.name,
        decision: x.note,
      });
      return result;
    }
    Object.assign(request, {
      status: "Rejected",
      reviewedAt: new Date().toISOString(),
      reviewedBy: a.name,
      decision: x.note,
    });
    return v;
  }
  if (action === "requestChange") {
    if (a.role !== "hr") throw new Error("Only HR can raise a request");
    const x = z
      .object({
        action: z.enum(["client", "member", "removeClient", "removeMember"]),
        payload: z.record(z.unknown()),
        reason: text.min(1),
      })
      .parse(p);
    const old =
      x.action === "client" || x.action === "removeClient"
        ? v.clients.find((c) => c.id === x.payload.id)
        : v.members.find((m) => m.id === x.payload.id);
    if (
      (x.action === "member" && x.payload.role !== "employee") ||
      ((x.action === "member" || x.action === "removeMember") &&
        old &&
        "role" in old &&
        old.role !== "employee")
    )
      throw new Error("HR may request employee account changes only");
    applyAuthorized(
      v,
      {
        role: "super_admin",
        memberId: "owner",
        email: a.email,
        name: a.name,
        clientId: "",
      },
      x.action,
      x.payload,
    );
    if (
      v.requests.some(
        (r) =>
          r.status === "Pending" &&
          r.action === x.action &&
          (x.payload.id
            ? r.payload.id === x.payload.id
            : r.payload.email === x.payload.email),
      )
    )
      throw new Error("A matching request is already pending");
    v.requests.push({
      id: crypto.randomUUID(),
      action: x.action,
      payload: x.payload,
      before: JSON.stringify(old || null),
      reason: x.reason,
      requestedBy: a.memberId,
      requestedName: a.name,
      createdAt: new Date().toISOString(),
      status: "Pending",
    });
    return v;
  }
  if (action === "removeClient" || action === "removeMember") {
    if (a.role !== "super_admin") throw new Error("Owner approval required");
    const x = z.object({ id }).parse(p);
    if (action === "removeClient") {
      const c = v.clients.find((c) => c.id === x.id);
      if (!c) throw new Error("Client not found");
      c.active = false;
      v.members.forEach((m) => {
        if (m.role === "client" && m.clientId === c.id) m.active = false;
      });
    } else {
      const m = v.members.find((m) => m.id === x.id);
      if (!m) throw new Error("Account not found");
      m.active = false;
    }
    return v;
  }
  if (action === "profile") {
    const x = z
      .object({
        id,
        name: text.min(1),
        phone: text,
        whatsapp: text.optional(),
        dob: z.union([date, z.literal("")]).optional(),
        address: text,
        designation: text,
        joiningDate: z.union([date, z.literal("")]),
        employmentType: z.enum([
          "",
          "Freelancer",
          "On-role",
          "Temporary",
          "Onsite",
        ]),
        bio: text,
      })
      .parse(p);
    const m = v.members.find((t) => t.id === x.id);
    if (!m || m.role === "client")
      throw new Error("Employee profile not found");
    if (
      !(
        a.role === "super_admin" ||
        (a.role === "hr" && (m.role === "employee" || m.id === a.memberId)) ||
        (a.role === "employee" && m.id === a.memberId)
      )
    )
      throw new Error("You can update only your own profile");
    if (a.role === "employee" && x.joiningDate !== (m.joiningDate || ""))
      throw new Error("Joining date is managed by HR / Super Admin");
    if (x.dob && x.dob > today())
      throw new Error("DOB cannot be in the future");
    Object.assign(m, x);
    return v;
  }
  if (action === "service") {
    if (!manager) throw new Error("Service pricing requires HR or Super Admin");
    const price = z.preprocess(
      (x) => (x === "" || x === null ? null : x),
      z.coerce.number().finite().min(0).max(100000000).nullable(),
    );
    const x = z
      .object({
        id: id.optional(),
        code: z
          .string()
          .trim()
          .regex(/^[0-9]{1,12}$/, "Enter a numeric service code")
          .optional(),
        name: text.min(1),
        description: text,
        price,
        unit: z.enum(["Project", "Month", "Item", "Hour", "Day"]),
        active: z.boolean(),
        offerName: text,
        offerPrice: price,
        offerStart: z.union([date, z.literal("")]),
        offerEnd: z.union([date, z.literal("")]),
      })
      .parse(p);
    if (
      x.offerPrice !== null &&
      (!x.offerStart ||
        !x.offerEnd ||
        x.offerEnd < x.offerStart ||
        x.price === null ||
        x.offerPrice > x.price)
    )
      throw new Error(
        "An offer needs a base price, valid start/end dates, and an offer price no higher than the base price",
      );
    const old = v.services.find((t) => t.id === x.id);
    if (x.id && !old) throw new Error("Service not found");
    const code =
      old?.code ||
      String(Math.max(2000, ...v.services.map((s) => Number(s.code) || 0)) + 1);
    if (v.services.some((t) => t.code === code && t.id !== x.id))
      throw new Error("Service code already exists");
    const item = {
      ...x,
      code,
      id: old?.id || crypto.randomUUID(),
      history: old?.history || [],
    };
    const keys = [
      "price",
      "offerPrice",
      "offerName",
      "offerStart",
      "offerEnd",
    ];
    if (!old || keys.some((k) => old[k] !== x[k]))
      item.history = [
        ...item.history,
        {
          at: new Date().toISOString(),
          price: x.price,
          offerPrice: x.offerPrice,
          offerName: x.offerName,
          offerStart: x.offerStart,
          offerEnd: x.offerEnd,
        },
      ];
    if (old) v.services[v.services.indexOf(old)] = item;
    else v.services.push(item);
    return v;
  }
  if (action === "member") {
    if (a.role !== "super_admin")
      throw new Error("Submit an employee request for owner approval");
    if (!manager) throw new Error("Forbidden");
    const x = z
      .object({
        id: id.optional(),
        name: text.min(1),
        email: z
          .string()
          .email()
          .transform((x) => x.toLowerCase()),
        role: z.enum(["employee", "hr", "client"]),
        clientId: text,
        designation: text,
        active: z.boolean(),
        salary: z.coerce.number().min(0).max(10000000).optional().default(0),
        salaryType: z.enum(["Monthly", "Hourly"]).optional().default("Monthly"),
        phone: text.optional().default(""),
        joiningDate: z.union([date, z.literal("")]).optional().default(""),
        department: text.optional().default(""),
        employmentType: text.optional().default("On-role"),
        skills: z.union([z.array(text), text]).optional().default([]),
        password: z.string().max(128).optional(),
      })
      .parse(p);
    if (typeof x.skills === "string") {
      x.skills = x.skills.split(",").map((s) => s.trim()).filter(Boolean);
    }
    const old = v.members.find((m) => m.id === x.id);
    if (x.id && !old) throw new Error("Member not found");
    if (
      x.email === a.email.toLowerCase() ||
      v.members.some((m) => m.email === x.email && m.id !== x.id)
    )
      throw new Error("Email already has an account");
    if (x.role === "client") {
      const c = v.clients.find((c) => c.id === x.clientId);
      if (!c || c.email.toLowerCase() !== x.email)
        throw new Error("Client login email must match the selected client");
    } else x.clientId = "";
    const { password, ...memberFields } = x;
    const passwordHash =
      password && password.trim()
        ? hashPassword(password)
        : old?.passwordHash;
    const salary = Number(memberFields.salary) || 0;
    const salaryType = memberFields.salaryType || "Monthly";
    const hourlyRate = salary
      ? Math.round(salary / (salaryType === "Hourly" ? 1 : 200))
      : 0;
    const member = {
      ...old,
      ...memberFields,
      ...(passwordHash ? { passwordHash } : {}),
      salary,
      salaryType,
      hourlyRate,
      id: old?.id || crypto.randomUUID(),
      employeeCode:
        old?.employeeCode ||
        (memberFields.role !== "client"
          ? "DIXAZ" + String(++v.employeeSeq).padStart(5, "0")
          : undefined),
      userId: old?.email === memberFields.email ? old.userId : undefined,
    };
    if (old) v.members[v.members.indexOf(old)] = member;
    else v.members.push(member);
    return v;
  }
  if (action === "setPassword") {
    if (a.role !== "super_admin")
      throw new Error("Only Super Admin can set user passwords");
    const x = z
      .object({
        target: z.enum(["member", "client", "owner"]),
        id: id.optional().default(""),
        password: z.string().min(4).max(128),
      })
      .parse(p);
    const pwHash = hashPassword(x.password);
    if (x.target === "owner") {
      v.settings.adminPasswordHash = pwHash;
    } else if (x.target === "member") {
      const m = v.members.find((item) => item.id === x.id);
      if (!m) throw new Error("Member not found");
      m.passwordHash = pwHash;
    } else if (x.target === "client") {
      const c = v.clients.find((item) => item.id === x.id);
      if (!c) throw new Error("Client not found");
      c.passwordHash = pwHash;
      v.members = (v.members || []).map((m) =>
        m.role === "client" && m.clientId === c.id
          ? { ...m, passwordHash: pwHash }
          : m,
      );
    }
    return v;
  }
  if (action === "project") {
    if (!manager)
      throw new Error("Only HR or Super Admin can manage client projects");
    const x = z
      .object({
        id: id.optional(),
        clientId: id,
        name: text.min(1),
        description: text,
        due: date,
        startDate: z.union([date, z.literal("")]).optional().default(""),
        visible: z.boolean(),
        status: z
          .enum([
            "Active",
            "Not started",
            "In progress",
            "At risk",
            "Delayed",
            "Completed",
            "On Hold",
            "Cancelled",
          ])
          .optional()
          .default("Active"),
        budget: z.coerce.number().min(0).max(100000000).optional().default(0),
        contractValue: z.coerce.number().min(0).max(100000000).optional().default(0),
        quotationId: id.optional().default(""),
        salesLeadId: id.optional().default(""),
        projectManagerId: id.optional().default(""),
        teamIds: z.array(id).max(50).optional().default([]),
        serviceIds: z.array(id).max(50).optional().default([]),
        recurring: z.boolean().optional().default(false),
        milestones: z
          .array(
            z.object({
              id: id.optional(),
              title: text.min(1),
              due: z.union([date, z.literal("")]).optional().default(""),
              status: z.enum(["Pending", "In progress", "Completed"]).optional().default("Pending"),
              amount: z.coerce.number().min(0).optional().default(0),
              deliverableRequired: z.boolean().optional().default(true),
            }),
          )
          .max(50)
          .optional(),
      })
      .parse(p);
    if (!v.clients.some((c) => c.id === x.clientId))
      throw new Error("Client not found");
    const old = v.projects.find((t) => t.id === x.id);
    if (x.id && !old) throw new Error("Project not found");
    if (x.status === "Completed" && old) {
      const pTasks = v.tasks.filter((t) => t.projectId === old.id);
      const pendingReviews = pTasks.some((t) => t.reviewState === "Submitted");
      const incompleteMilestones = (x.milestones ?? old.milestones ?? []).some(
        (m) => m.deliverableRequired !== false && m.status !== "Completed",
      );
      if (pendingReviews || incompleteMilestones) {
        throw new Error(
          "Cannot complete project while mandatory milestones or submitted reviews are pending",
        );
      }
    }
    const milestones = (x.milestones ?? old?.milestones ?? []).map((m) => ({
      ...m,
      id: m.id || crypto.randomUUID(),
    }));
    const proj = {
      ...old,
      ...x,
      milestones,
      contractValue: x.contractValue || x.budget || old?.contractValue || 0,
      id: old?.id || crypto.randomUUID(),
    };
    if (old) v.projects[v.projects.indexOf(old)] = proj;
    else v.projects.push(proj);
    return v;
  }
  if (action === "task") {
    if (!manager) throw new Error("Forbidden");
    const x = z
      .object({
        id: id.optional(),
        projectId: id.optional().default(""),
        clientId: id.optional().default(""),
        serviceId: id.optional(),
        title: text.min(1),
        description: text,
        assigneeId: id,
        startDate: z.union([date, z.literal("")]).optional().default(""),
        due: date,
        priority: z.enum(["Normal", "High", "Urgent"]),
        visible: z.boolean(),
        publicSummary: text,
        workCategory: z.enum(["Small", "Medium", "Large"]).optional(),
        classificationOverrideReason: text.optional().default(""),
        estimatedHours: z.coerce.number().min(0).max(1000).optional().default(0),
        billable: z.boolean().optional().default(true),
        billablePrice: z.coerce.number().min(0).max(100000000).optional().default(0),
        costRate: z.coerce.number().min(0).max(1000000).optional().default(0),
        overrideLeave: z.boolean().optional().default(false),
        overrideReason: text.optional().default(""),
        referenceUrl: z
          .union([
            z
              .string()
              .url()
              .refine(
                (v) => /^https?:\/\//.test(v),
                "Use an HTTP or HTTPS link",
              ),
            z.literal(""),
          ])
          .optional(),
        correction: text.optional(),
        reopen: z.boolean().optional(),
      })
      .parse(p);
    if (x.projectId && !v.projects.some((t) => t.id === x.projectId)) {
      throw new Error("Project not found");
    }
    if (x.clientId && !v.clients.some((c) => c.id === x.clientId)) {
      throw new Error("Client not found");
    }
    if (
      !v.members.some(
        (m) => m.id === x.assigneeId && m.role === "employee" && m.active,
      )
    )
      throw new Error("Select an active employee");
    const leaveOverlap = findOverlappingLeave(
      v.leaves || [],
      x.assigneeId,
      x.startDate || x.due,
      x.due,
    );
    if (leaveOverlap && !x.overrideLeave) {
      throw new Error(
        `Employee has approved leave (${leaveOverlap.from} to ${leaveOverlap.to}). Enable override with a reason to assign.`,
      );
    }
    if (leaveOverlap && x.overrideLeave && !x.overrideReason?.trim()) {
      throw new Error("Provide a reason for overriding approved leave");
    }
    const old = v.tasks.find((t) => t.id === x.id);
    if (x.id && !old) throw new Error("Task not found");
    const service = x.serviceId
      ? v.services.find((s) => s.id === x.serviceId)
      : null;
    if (x.serviceId && !service) throw new Error("Service not found");
    if (
      old &&
      (x.assigneeId !== old.assigneeId || x.reopen) &&
      v.timers.some((tm) => tm.taskId === old.id)
    )
      throw new Error(
        "Employee must save the active timer before reassigning or reopening work",
      );
    const { correction, reopen, overrideLeave, overrideReason, ...fields } = x;
    const proj = x.projectId ? v.projects.find((pr) => pr.id === x.projectId) : null;
    const resolvedClientId = x.clientId || proj?.clientId || "";
    const isClientWork = Boolean(x.projectId || resolvedClientId);
    const assignmentHistory = [...(old?.assignmentHistory || [])];
    if (!old || old.assigneeId !== x.assigneeId) {
      assignmentHistory.push({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        fromId: old?.assigneeId || "",
        toId: x.assigneeId,
        byId: a.memberId,
        byName: a.name,
        reason: overrideReason || (old ? "Reassigned" : "Initial assignment"),
      });
    }
    const task = {
      ...old,
      ...fields,
      clientId: resolvedClientId,
      billable: isClientWork ? x.billable : x.billablePrice > 0,
      workCategory: x.workCategory || old?.workCategory || (x.projectId ? "Medium" : "Small"),
      serviceCode: service ? service.code : "",
      serviceName: service ? service.name : "",
      reviewState: reopen
        ? "Changes requested"
        : old?.reviewState || "Not submitted",
      referenceUrl: x.referenceUrl ?? old?.referenceUrl ?? "",
      id: old?.id || crypto.randomUUID(),
      status: reopen ? "In progress" : old?.status || "Pending",
      progress: reopen ? Math.min(old?.progress || 0, 99) : old?.progress || 0,
      assignmentHistory,
      history: [...(old?.history || [])],
    };
    if (reopen && !correction?.trim())
      throw new Error("Explain the correction before reopening");
    task.history.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      actorId: a.memberId,
      actorName: a.name,
      kind: reopen
        ? "Reopened for corrections"
        : old
          ? "Task updated"
          : "Task assigned",
      note:
        [
          correction,
          old && old.description !== x.description
            ? "Updated brief: " + x.description
            : !old
              ? x.description
              : "",
          old && old.referenceUrl !== task.referenceUrl
            ? "Reference: " + task.referenceUrl
            : "",
          old && old.assigneeId !== x.assigneeId
            ? "Reassigned to " +
              v.members.find((m) => m.id === x.assigneeId)?.name
            : "",
          overrideReason ? "Leave override: " + overrideReason : "",
        ]
          .filter(Boolean)
          .join("\n") || "Task details updated",
      status: task.status,
      progress: task.progress,
    });
    if (old) v.tasks[v.tasks.indexOf(old)] = task;
    else v.tasks.push(task);
    appendMessage(
      v,
      a,
      task.assigneeId,
      (old ? "Task updated: " : "New task: ") +
        task.title +
        ". " +
        (correction || task.description),
      task.id,
    );
    pushNotification(v, {
      title: `${old ? "Task updated" : "New task assigned"}: ${task.title}`,
      message: `Due ${task.due} · ${task.priority} priority`,
      category: "task",
      targetMemberId: task.assigneeId,
      linkTab: "My tasks",
      entityId: task.id,
      eventKey: `task-${task.id}-${task.history.length}`,
    });
    return v;
  }
  if (action === "convertTaskToProject") {
    if (!manager) throw new Error("Only HR or Super Admin can convert tasks");
    const x = z.object({ taskId: id.min(1), name: text.optional() }).parse(p);
    const task = v.tasks.find((t) => t.id === x.taskId);
    if (!task) throw new Error("Task not found");
    if (task.projectId) throw new Error("Task is already part of a project");
    if (!task.clientId) throw new Error("Task has no client assigned");
    const newProj = {
      id: crypto.randomUUID(),
      clientId: task.clientId,
      name: x.name?.trim() || `${task.title} (Project)`,
      description: task.description || "",
      due: task.due || today(),
      visible: task.visible !== false,
      status: "Active",
      budget: Number(task.billablePrice) || 0,
      contractValue: Number(task.billablePrice) || 0,
      serviceIds: task.serviceId ? [task.serviceId] : [],
      teamIds: task.assigneeId ? [task.assigneeId] : [],
      milestones: [],
      progress: task.progress || 0,
    };
    v.projects.push(newProj);
    task.projectId = newProj.id;
    task.workCategory = "Medium";
    task.history = [
      ...(task.history || []),
      {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        actorId: a.memberId,
        actorName: a.name,
        kind: "Converted to project",
        note: `Promoted to project "${newProj.name}"`,
        status: task.status,
        progress: task.progress,
      },
    ];
    return v;
  }
  if (action === "payrollGenerate") {
    if (!manager) throw new Error("Only HR or Super Admin can prepare payroll");
    const x = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(p);
    v.payrolls ??= [];
    const activeEmployees = v.members.filter(
      (m) => m.active && (m.role === "employee" || m.role === "hr"),
    );
    let created = 0;
    for (const m of activeEmployees) {
      if (v.payrolls.some((pr) => pr.memberId === m.id && pr.month === x.month))
        continue;
      const draft = calculatePayrollDraft(v, m, x.month);
      v.payrolls.push({
        ...draft,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        createdBy: a.name,
      });
      created++;
    }
    if (created === 0)
      throw new Error(`Payroll drafts already exist for all active staff in ${x.month}`);
    return v;
  }
  if (action === "payrollUpdate") {
    if (!manager) throw new Error("Forbidden");
    const x = z
      .object({
        id: id.min(1),
        overtimeAmount: z.coerce.number().min(0).default(0),
        bonuses: z.coerce.number().min(0).default(0),
        reimbursements: z.coerce.number().min(0).default(0),
        deductions: z.coerce.number().min(0).default(0),
        advances: z.coerce.number().min(0).default(0),
        notes: text.optional().default(""),
      })
      .parse(p);
    v.payrolls ??= [];
    const pr = v.payrolls.find((r) => r.id === x.id);
    if (!pr) throw new Error("Payroll record not found");
    if (pr.status === "Finalized")
      throw new Error("Finalized payroll cannot be modified");
    Object.assign(pr, x);
    pr.netPay = Math.max(
      0,
      Math.round(
        (Number(pr.grossPay) || 0) +
          x.overtimeAmount +
          x.bonuses +
          x.reimbursements -
          x.deductions -
          x.advances,
      ),
    );
    return v;
  }
  if (action === "payrollFinalize") {
    if (a.role !== "super_admin")
      throw new Error("Only Super Admin can authorize and finalize payroll");
    const x = z.object({ id: id.min(1) }).parse(p);
    v.payrolls ??= [];
    const pr = v.payrolls.find((r) => r.id === x.id);
    if (!pr) throw new Error("Payroll record not found");
    if (pr.status === "Finalized")
      throw new Error("Payroll already finalized");
    pr.status = "Finalized";
    pr.finalizedAt = new Date().toISOString();
    pr.finalizedBy = a.name;
    v.expenses ??= [];
    if (!v.expenses.some((e) => e.payrollId === pr.id)) {
      v.expenses.push({
        id: crypto.randomUUID(),
        payrollId: pr.id,
        category: `Salary — ${pr.memberName} (${pr.month})`,
        kind: "salary",
        projectId: "",
        memberId: pr.memberId,
        amount: pr.netPay,
        date: today(),
        paymentMode: "Bank transfer",
        reference: `PAY-${pr.month}-${pr.employeeCode || pr.memberId.slice(0, 6)}`,
        notes: `Auto-synced from finalized payroll (${pr.daysPresent} days, ${pr.workedHours}h)`,
      });
    }
    return v;
  }
  if (action === "markNotificationRead") {
    const x = z.object({ id: id.min(1) }).parse(p);
    v.notifications ??= [];
    const n = v.notifications.find((item) => item.id === x.id);
    if (n) {
      n.readBy = Array.from(new Set([...(n.readBy || []), a.memberId]));
    }
    return v;
  }
  if (action === "markAllNotificationsRead") {
    v.notifications ??= [];
    v.notifications.forEach((n) => {
      n.readBy = Array.from(new Set([...(n.readBy || []), a.memberId]));
    });
    return v;
  }
  if (action === "dailyUpdate") {
    if (a.role !== "employee")
      throw new Error(
        "Daily updates must be submitted by the assigned employee",
      );
    const x = z
      .object({
        taskId: id,
        date,
        summary: text.min(1),
        blocker: text,
        hours: z.coerce.number().min(0).max(24),
        status: z.enum(statuses),
        progress: z.coerce.number().int().min(0).max(100),
      })
      .parse(p);
    const task = v.tasks.find(
      (t) => t.id === x.taskId && t.assigneeId === a.memberId,
    );
    if (!task) throw new Error("You can update only your assigned tasks");
    if (x.date !== today())
      throw new Error("Submit updates for today (India time)");
    if (
      (x.status === "Completed" && x.progress !== 100) ||
      (x.status !== "Completed" && x.progress === 100)
    )
      throw new Error("Use Completed with 100% progress");
    if (
      v.updates
        .filter((t) => t.memberId === a.memberId && t.date === x.date)
        .reduce((a, b) => a + b.hours, 0) +
        x.hours >
      24
    )
      throw new Error("Daily logged hours cannot exceed 24");
    v.updates.push({
      ...x,
      id: crypto.randomUUID(),
      memberId: a.memberId,
      createdAt: new Date().toISOString(),
    });
    task.status = x.status;
    task.progress = x.progress;
    task.history = [
      ...(task.history || []),
      {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        actorId: a.memberId,
        actorName: a.name,
        kind: "Employee update",
        note: x.summary + (x.blocker ? "\nBlocker: " + x.blocker : ""),
        status: x.status,
        progress: x.progress,
      },
    ];
    return v;
  }
  if (action === "taskReview") {
    if (!manager) throw new Error("Forbidden");
    const x = z
      .object({
        id,
        status: z.enum(statuses),
        progress: z.coerce.number().int().min(0).max(100),
        note: text.default(""),
      })
      .parse(p);
    const t = v.tasks.find((t) => t.id === x.id);
    if (!t) throw new Error("Task not found");
    if (
      (x.status === "Completed" && x.progress !== 100) ||
      (x.status !== "Completed" && x.progress === 100)
    )
      throw new Error("Use Completed with 100% progress");
    if (t.status === "Completed" && x.status !== "Completed" && !x.note.trim())
      throw new Error("Add a correction note to reopen this task");
    t.status = x.status;
    t.progress = x.progress;
    t.history = [
      ...(t.history || []),
      {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        actorId: a.memberId,
        actorName: a.name,
        kind: "HR / owner review",
        note: x.note || "Status reviewed",
        status: x.status,
        progress: x.progress,
      },
    ];
    return v;
  }
  if (
    a.role === "hr" &&
    [
      "package",
      "document",
      "publish",
      "quoteStatus",
      "convert",
      "payment",
      "followup",
      "resolve",
      "monthly",
      "expense",
      "removeExpense",
      "removeDocument",
    ].includes(action)
  )
    return apply(v, action, p);
  if (a.role !== "super_admin")
    throw new Error("Forbidden: this action requires Super Admin");
  return apply(v, action, p);
}

export function canUploadAsset(s, a, kind, targetId) {
  if (kind === "paymentQR")
    return a.role === "super_admin" && targetId === "business";
  if (kind === "clientLogo")
    return (
      s.clients.some((c) => c.id === targetId) &&
      (a.role === "super_admin" ||
        (a.role === "client" && a.clientId === targetId))
    );
  const m = s.members.find((m) => m.id === targetId && m.role !== "client");
  if (!m) return false;
  if (kind === "certificate" || kind === "appointment")
    return (
      a.role === "super_admin" || (a.role === "hr" && m.role === "employee")
    );
  return (
    a.role === "super_admin" ||
    (a.role === "hr" && (m.role === "employee" || m.id === a.memberId)) ||
    (a.role === "employee" && m.id === a.memberId)
  );
}

export function canReadAsset(s, a, file) {
  if (file.kind === "paymentQR")
    return (
      a.role === "super_admin" ||
      a.role === "hr" ||
      (a.role === "client" &&
        s.documents.some(
          (d) =>
            d.clientId === a.clientId &&
            d.status !== "Draft" &&
            d.business.paymentQrId === file.id,
        ))
    );
  if (file.kind === "clientLogo")
    return (
      s.clients.some((c) => c.id === file.targetId) &&
      (a.role === "super_admin" ||
        a.role === "hr" ||
        (a.role === "client" && a.clientId === file.targetId))
    );
  const m = s.members.find((m) => m.id === file.targetId);
  return (
    !!m &&
    (a.role === "super_admin" ||
      (a.role === "hr" && (m.role === "employee" || m.id === a.memberId)) ||
      (a.role === "employee" && m.id === a.memberId))
  );
}

