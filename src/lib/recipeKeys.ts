/**
 * 三个 1.16.x 配方键与成品处理器的「YAML 原样结构 → 编辑器类型」归一化。
 *
 * 归一化只做一件事：把插件读得到的字段挑出来放进具名字段，把其余内容
 * 原样收进 extra。绝不因为编辑器不认识某个键就丢掉它 —— 其它插件可以
 * 注册自定义的世界条件、剩余物动作与成品处理器组件，编辑器必须原样写回。
 */
import type {
  RemainderRule,
  ResultProcessorAction,
  ResultProcessorData,
  ResultProcessors,
  WorldConditionValue,
  WorldConditions,
} from '../types/recipe';

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

/** 把除 keys 以外的键收成一个对象；没有就返回 undefined。 */
function restOf(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  const rest: Record<string, unknown> = {};
  let has = false;
  for (const [key, value] of Object.entries(source)) {
    if (keys.includes(key)) continue;
    rest[key] = value;
    has = true;
  }
  return has ? rest : undefined;
}

// ---------- world_conditions ----------

/**
 * 世界条件的值插件接受：字符串、整数、{ min, max }，或它们的列表。
 * 其它写法（浮点、布尔、嵌套列表）插件会在加载时抛 RecipeLoadException，
 * 但这里仍然原样保留：校验层会指出问题，编辑器不该先一步把它改掉。
 */
function asWorldConditionValue(raw: unknown): WorldConditionValue {
  if (typeof raw === 'string' || typeof raw === 'number') return raw;
  if (Array.isArray(raw)) {
    return raw.map((item) =>
      isPlainObject(item) ? (item as { min?: number | null; max?: number | null }) : (item as never),
    ) as WorldConditionValue;
  }
  if (isPlainObject(raw)) return raw as { min?: number | null; max?: number | null };
  // 插件会直接抛异常的写法：保留原值，交给校验层报错
  return raw as WorldConditionValue;
}

export function normalizeWorldConditions(raw: unknown): WorldConditions | null {
  if (!isPlainObject(raw)) return null;
  const out: WorldConditions = {};
  for (const [key, value] of Object.entries(raw)) {
    out[key] = asWorldConditionValue(value);
  }
  return out;
}

// ---------- remainders ----------

const REMAINDER_KNOWN_KEYS = ['ingredient', 'action', 'damage', 'item'] as const;

/**
 * 一条剩余物规则。
 *
 * ingredient 与 action 用 getString 读取：写成了数字或列表时插件读到的是 null，
 * 规则整条被跳过。这里把非字符串原样转成字符串保留，交给校验层报错，
 * 至少不会让用户在界面上看不到自己写过什么。
 */
export function normalizeRemainderRule(raw: unknown): RemainderRule {
  if (!isPlainObject(raw)) {
    return { ingredient: raw === undefined || raw === null ? '' : String(raw), action: '' };
  }
  const rule: RemainderRule = {
    ingredient: raw.ingredient === undefined || raw.ingredient === null ? '' : String(raw.ingredient),
    action: raw.action === undefined || raw.action === null ? '' : String(raw.action),
  };
  if (typeof raw.damage === 'number') rule.damage = raw.damage;
  else if (raw.damage !== undefined && raw.damage !== null) rule.damage = raw.damage as number;
  if (typeof raw.item === 'string') rule.item = raw.item;
  else if (raw.item !== undefined && raw.item !== null) rule.item = String(raw.item);
  const extra = restOf(raw, REMAINDER_KNOWN_KEYS);
  if (extra) rule.extra = extra;
  return rule;
}

export function normalizeRemainders(raw: unknown): RemainderRule[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map(normalizeRemainderRule);
}

// ---------- result_processors ----------

const ACTION_KNOWN_KEYS = ['type', 'data'] as const;

/**
 * 一个处理动作。
 *
 * 插件 parseAndAddProcessor 用 entry.getString("type") 读行为名：
 * 写成了数字或列表时读不到，动作被跳过（"Missing 'type'"）。这里同样转成
 * 字符串保留，校验层会报「缺 type」。
 */
export function normalizeProcessorAction(raw: unknown): ResultProcessorAction {
  if (!isPlainObject(raw)) {
    return { type: raw === undefined || raw === null ? '' : String(raw) };
  }
  const action: ResultProcessorAction = {
    type: raw.type === undefined || raw.type === null ? '' : String(raw.type),
  };
  // data 必须是配置节；写成标量时插件读到 null，动作按「没有 data」处理
  if (isPlainObject(raw.data)) action.data = raw.data as ResultProcessorData;
  const extra = restOf(raw, ACTION_KNOWN_KEYS);
  if (extra) action.extra = extra;
  return action;
}

/**
 * 成品处理器表。
 *
 * 插件对每个组件名：值是列表就逐项处理，否则当配置节处理。
 * 列表里的元素不是映射时插件直接跳过（"Invalid result_processor entry"），
 * 这里仍保留成 type 为空的占位动作，让用户看得见并由校验层报出来。
 */
export function normalizeResultProcessors(raw: unknown): ResultProcessors | null {
  if (!isPlainObject(raw)) return null;
  const out: ResultProcessors = {};
  for (const [name, value] of Object.entries(raw)) {
    out[name] = Array.isArray(value)
      ? value.map(normalizeProcessorAction)
      : normalizeProcessorAction(value);
  }
  return out;
}

// ---------- 反向：编辑器类型 → YAML 结构 ----------

/** 一条剩余物规则写回 YAML 时的键顺序：先 ingredient / action，再其余。 */
export function remainderRuleToYaml(rule: RemainderRule): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ingredient: rule.ingredient,
    action: rule.action,
  };
  if (rule.damage !== undefined) out.damage = rule.damage;
  if (rule.item !== undefined) out.item = rule.item;
  if (rule.extra) Object.assign(out, rule.extra);
  return out;
}

export function processorActionToYaml(action: ResultProcessorAction): Record<string, unknown> {
  const out: Record<string, unknown> = { type: action.type };
  if (action.data && Object.keys(action.data).length > 0) out.data = action.data;
  if (action.extra) Object.assign(out, action.extra);
  return out;
}

/**
 * 成品处理器表写回 YAML。
 *
 * 只有一个动作且它没有 extra 时压成单个映射：插件两种写法都认，
 * 但单映射是文档里的常用写法，压平后 diff 更小。
 */
export function resultProcessorsToYaml(
  processors: ResultProcessors,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(processors)) {
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      out[name] = value.map(processorActionToYaml);
    } else {
      out[name] = processorActionToYaml(value);
    }
  }
  return out;
}
