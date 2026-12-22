export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isMonth = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

function requireValue(condition, field) {
  if (!condition) throw new ApiError(400, 'Invalid ' + field + '.');
}

function string(value, field, limit = 1000) {
  requireValue(typeof value === 'string' && value.length <= limit, field);
  return value;
}

function id(value) {
  requireValue((typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0, 'record ID');
  return Number(value);
}

function list(value, field, convert) {
  requireValue(Array.isArray(value), field);
  const result = value.map(convert);
  const ids = result.filter(item => item.id !== undefined).map(item => item.id);
  requireValue(new Set(ids).size === ids.length, field + ' IDs');
  return result;
}

function normalizeMeals(meals) {
  requireValue(isRecord(meals), 'meals');
  return Object.fromEntries(Object.entries(meals).map(([date, counts]) => {
    requireValue(isDate(date) && isRecord(counts), 'meal date');
    return [date, Object.fromEntries(Object.entries(counts).map(([memberId, count]) => {
      requireValue(isNumber(count) && count >= 0, 'meal count');
      return [id(memberId), count];
    }))];
  }));
}

function member(item) {
  requireValue(isRecord(item), 'member');
  const name = string(item.name, 'member name', 160);
  requireValue(name.trim(), 'member name');
  return { id: id(item.id), name, phone: string(item.phone ?? '', 'phone number', 60) };
}

function cost(item) {
  requireValue(isRecord(item) && isNumber(item.amount) && item.amount > 0 && isDate(item.date), 'expense');
  return {
    id: id(item.id),
    memberId: item.memberId === 'mess_fund' ? item.memberId : id(item.memberId),
    amount: item.amount,
    note: string(item.note ?? '', 'expense note'),
    date: item.date
  };
}

function notice(item) {
  requireValue(isRecord(item) && isDate(item.fromDate) && isDate(item.resumeDate) &&
    item.resumeDate > item.fromDate && ['active', 'superseded', 'cancelled'].includes(item.status), 'meal-off notice');
  return {
    id: id(item.id),
    memberId: id(item.memberId),
    memberName: string(item.memberName ?? '', 'notice name', 160),
    fromDate: item.fromDate,
    resumeDate: item.resumeDate,
    note: string(item.note ?? '', 'notice note'),
    createdAt: string(item.createdAt ?? '', 'notice time', 100),
    status: item.status
  };
}

function log(item) {
  requireValue(isRecord(item), 'audit log');
  return {
    user: string(item.user, 'log user', 160),
    time: string(item.time ?? '', 'log time', 100),
    timestamp: isNumber(item.timestamp) ? item.timestamp : null,
    action: string(item.action, 'log action', 2500),
    type: string(item.type ?? 'general', 'log type', 80),
    actorId: item.actorId == null ? null : id(item.actorId),
    details: isRecord(item.details) ? Object.fromEntries(Object.entries(item.details).filter(
      ([key, value]) => /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(key) &&
        (isNumber(value) || (typeof value === 'string' && value.length <= 1000) || value === null)
    )) : null
  };
}

function normalizeBackups(backups) {
  requireValue(isRecord(backups), 'monthly backups');
  return Object.fromEntries(Object.entries(backups).map(([month, item]) => {
    requireValue(isMonth(month) && isRecord(item) && [item.totalCost, item.totalMeals, item.rate].every(isNumber),
      'monthly backup');
    return [month, {
      month, totalCost: item.totalCost, totalMeals: item.totalMeals, rate: item.rate,
      savedAt: string(item.savedAt ?? '', 'backup time', 100),
      savedBy: string(item.savedBy ?? '', 'backup user', 160),
      memberStats: list(item.memberStats ?? [], 'backup member records', entry => {
        requireValue(isRecord(entry) && isNumber(entry.mMeals) && isNumber(entry.mPaid), 'backup member record');
        return { ...member(entry), mMeals: entry.mMeals, mPaid: entry.mPaid };
      })
    }];
  }));
}

export function emptyData() {
  return { members: [], meals: {}, costs: [], logs: [], monthlyBackups: {}, mealOffNotices: [] };
}

export function normalizeData(data) {
  requireValue(isRecord(data), 'database');
  return {
    members: list(data.members, 'members', member),
    meals: normalizeMeals(data.meals),
    costs: list(data.costs, 'expenses', cost),
    logs: list(data.logs ?? [], 'audit logs', log).slice(0, 500),
    monthlyBackups: normalizeBackups(data.monthlyBackups ?? {}),
    mealOffNotices: list(data.mealOffNotices ?? [], 'meal-off notices', notice)
  };
}

export function viewData(data, user) {
  if (user.role === 'admin') return data;
  return {
    ...data,
    members: data.members.map(item => item.id === user.id ? item : { id: item.id, name: item.name }),
    logs: data.logs.filter(item =>
      item.actorId === user.id ||
      (item.actorId == null && item.user.trim().toLowerCase() === user.name.trim().toLowerCase())
    ),
    monthlyBackups: Object.fromEntries(Object.entries(data.monthlyBackups).map(([month, item]) =>
      [month, { ...item, memberStats: item.memberStats.filter(entry => entry.id === user.id) }])),
    mealOffNotices: data.mealOffNotices.filter(item => item.memberId === user.id)
  };
}

function replaceOwn(previous, proposed, memberId, field) {
  const own = proposed.filter(item => item.memberId === memberId);
  const others = previous.filter(item => item.memberId !== memberId);
  const otherIds = new Set(others.map(item => item.id));
  requireValue(own.every(item => !otherIds.has(item.id)), field + ' IDs');
  const updates = new Map(own.map(item => [item.id, item]));
  const surviving = previous.flatMap(item => {
    if (item.memberId !== memberId) return [item];
    const replacement = updates.get(item.id);
    updates.delete(item.id);
    return replacement ? [replacement] : [];
  });
  return [...surviving, ...updates.values()];
}

export function mergeMemberChanges(current, proposed, user) {
  const meals = { ...current.meals };
  const entries = [];
  const timestamp = Date.now();
  const time = new Date(timestamp).toISOString();
  const audit = (action, type, details = null) => entries.push({
    user: user.name, actorId: user.id, timestamp, time, action, type, details
  });
  for (const [date, counts] of Object.entries(proposed.meals)) {
    const newVal = counts[user.id];
    const oldVal = current.meals[date]?.[user.id];
    if (newVal === undefined || newVal === oldVal) continue;
    meals[date] = { ...meals[date], [user.id]: newVal };
    audit('Meal updated for ' + date + ': ' + (oldVal ?? 'not entered') + ' → ' + newVal,
      oldVal === undefined ? 'meal_entry' : 'meal_edit', { memberId: user.id, date, oldVal: oldVal ?? null, newVal });
  }
  const costs = replaceOwn(current.costs, proposed.costs, user.id, 'expense');
  const mealOffNotices = replaceOwn(current.mealOffNotices, proposed.mealOffNotices.map(item =>
    item.memberId === user.id ? { ...item, memberName: user.name } : item), user.id, 'meal-off notice');
  if (JSON.stringify(costs) !== JSON.stringify(current.costs)) audit('Updated own expenses', 'cost_update');
  if (JSON.stringify(mealOffNotices) !== JSON.stringify(current.mealOffNotices)) audit('Updated own meal-off notices', 'meal_off');
  return { ...current, meals, costs, mealOffNotices, logs: [...entries, ...current.logs].slice(0, 500) };
}
