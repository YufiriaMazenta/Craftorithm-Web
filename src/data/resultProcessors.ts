/**
 * 成品处理器（result_processors）的数据模型。
 *
 * 这里是编辑器与校验共用的唯一一份组件清单：组件名、支持哪些行为、
 * 各行为的 data 字段、需要的服务器版本。清单逐条来自插件源码：
 *   ResultProcessorManager          —— 五个无条件注册的集合组件
 *   BaseComponentProcessors         —— 1.20 起可用的标量组件
 *   ComponentProcessors12005 / 12100 / 12102 / 12104 —— 按版本注册
 *   Behaviors                       —— 行为名
 *
 * 与插件不同的点（编辑器需要，不影响导出结果）：
 * - 插件允许其它插件在运行时注册组件和行为，这里只列内置的；
 *   遇到清单外的组件名或行为名，原样保留并标成「未知」，绝不删掉。
 */

/** 插件内置的五种行为（Behaviors）。 */
export const BEHAVIORS = [
  'copy_from_source',
  'merge_source',
  'add',
  'set',
  'remove',
] as const;
export type BehaviorId = (typeof BEHAVIORS)[number];

/**
 * data 里一个字段的取值形态。
 *
 * scriptable 表示可以写 <表达式>：插件 ValueProviders 只对字符串判
 * 「首尾是 <>」，因此数字 / 布尔 / 文本三种值都能写成脚本。
 */
export type FieldKind =
  | 'text'
  | 'int'
  | 'decimal'
  | 'bool'
  | 'key'
  | 'enum'
  | 'textList'
  | 'enchantList'
  | 'pdcEntries'
  | 'attributeList';

export interface FieldSpec {
  /** YAML 里的键名。textList / enchantList / pdcEntries / attributeList 用 value */
  key: string;
  kind: FieldKind;
  /** 必填：缺失时插件会跳过这个动作 */
  required?: boolean;
  /** 缺省值（插件在字段缺失时采用的值），仅用于界面提示 */
  fallback?: string | number | boolean;
  /** 枚举的可选值 */
  options?: readonly string[];
  /** 运行期钳制范围（ProcessorUtils.clampInt） */
  min?: number;
  max?: number;
}

export interface ComponentSpec {
  name: string;
  /** 支持的行为 */
  behaviors: readonly BehaviorId[];
  /** add / set 行为读的字段；没有 data 字段的组件为空 */
  fields: readonly FieldSpec[];
  /** 需要的最低服务器版本；插件在更低版本上不注册这个组件 */
  since?: string;
  /**
   * 行为是否依赖源物品。
   * 源物品只在有输入物品的配方（铁砧、锻造、酿造）里存在，
   * 工作台与熔炉配方里是 null，这类行为会被静默跳过。
   */
  needsSource?: boolean;
  /** 界面上的说明键后缀：processor.<name> */
  doc?: string;
}

const COPY_ADD_REMOVE = ['copy_from_source', 'add', 'remove'] as const;
const COPY_REMOVE = ['copy_from_source', 'remove'] as const;
const ALL_BEHAVIORS = ['copy_from_source', 'merge_source', 'add', 'set', 'remove'] as const;

/** 集合组件：五个行为全支持，add / set / remove 读 data。 */
const COLLECTION: readonly FieldSpec[] = [
  { key: 'value', kind: 'textList' },
];

/**
 * 内置组件清单。顺序按插件里的分组：集合组件、1.20、1.20.5、1.21、1.21.2、1.21.4。
 * since 与插件 ComponentProcessorsXxx.onLifecycle 里的版本判断一致。
 */
export const RESULT_PROCESSOR_COMPONENTS: readonly ComponentSpec[] = [
  // ---- 五个无条件注册的集合组件（ResultProcessorManager 构造器）----
  {
    name: 'lore',
    behaviors: ALL_BEHAVIORS,
    fields: COLLECTION,
    needsSource: true,
  },
  {
    name: 'enchantments',
    behaviors: ALL_BEHAVIORS,
    // add / set：顶层键是附魔 ID、值是等级；remove：value 列表（缺省时回退到全部键）
    fields: [{ key: 'value', kind: 'enchantList' }],
    needsSource: true,
  },
  {
    name: 'item_flag',
    behaviors: ALL_BEHAVIORS,
    fields: [{ key: 'value', kind: 'textList' }],
    needsSource: true,
  },
  {
    name: 'custom_persistent_data',
    behaviors: ALL_BEHAVIORS,
    // add / set：顶层键是 PDC 键；copy / merge：key + type；remove：value
    fields: [
      { key: 'value', kind: 'pdcEntries' },
      { key: 'key', kind: 'key' },
      { key: 'type', kind: 'text' },
    ],
    needsSource: true,
  },
  {
    name: 'attributes',
    behaviors: ALL_BEHAVIORS,
    fields: [{ key: 'value', kind: 'attributeList' }],
    needsSource: true,
  },

  // ---- 1.20 起可用（BaseComponentProcessors）----
  { name: 'all', behaviors: ['copy_from_source'], fields: [], needsSource: true },
  {
    name: 'display_name',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'text', required: true }],
    needsSource: true,
  },
  {
    name: 'trim',
    behaviors: COPY_ADD_REMOVE,
    fields: [
      { key: 'pattern', kind: 'key', required: true },
      { key: 'material', kind: 'key', required: true },
    ],
    needsSource: true,
  },
  {
    name: 'unbreakable',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'bool', fallback: false }],
    needsSource: true,
  },
  {
    name: 'custom_model_data',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'int', fallback: 0 }],
    needsSource: true,
  },
  {
    name: 'damage',
    behaviors: COPY_ADD_REMOVE,
    fields: [
      { key: 'value', kind: 'int', fallback: 0, min: 0 },
      { key: 'allow_exceed_max', kind: 'bool', fallback: false },
    ],
    needsSource: true,
  },
  {
    name: 'base_color',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'text', required: true }],
    needsSource: true,
  },
  {
    name: 'skull_profile',
    behaviors: COPY_ADD_REMOVE,
    fields: [
      { key: 'name', kind: 'text' },
      { key: 'uuid', kind: 'text' },
    ],
    needsSource: true,
  },

  // ---- 1.20.5 起可用 ----
  { name: 'food', behaviors: COPY_REMOVE, fields: [], since: '1.20.5+', needsSource: true },
  { name: 'potion', behaviors: COPY_REMOVE, fields: [], since: '1.20.5+', needsSource: true },
  {
    name: 'hide_tooltip',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'bool', fallback: false }],
    since: '1.20.5+',
    needsSource: true,
  },
  {
    name: 'item_name',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'text', required: true }],
    since: '1.20.5+',
    needsSource: true,
  },
  {
    name: 'max_stack_size',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'int', fallback: 1, min: 1, max: 99 }],
    since: '1.20.5+',
    needsSource: true,
  },
  {
    name: 'max_damage',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'int', fallback: 1, min: 1 }],
    since: '1.20.5+',
    needsSource: true,
  },
  {
    name: 'rarity',
    behaviors: COPY_ADD_REMOVE,
    fields: [
      { key: 'value', kind: 'enum', required: true, options: ['COMMON', 'UNCOMMON', 'RARE', 'EPIC'] },
    ],
    since: '1.20.5+',
    needsSource: true,
  },
  {
    name: 'fire_resistance',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'bool', fallback: true }],
    since: '1.20.5+',
    needsSource: true,
  },
  {
    name: 'enchantment_glint_override',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'bool', fallback: false }],
    since: '1.20.5+',
    needsSource: true,
  },

  // ---- 1.21 起可用 ----
  { name: 'tool', behaviors: COPY_REMOVE, fields: [], since: '1.21+', needsSource: true },

  // ---- 1.21.2 起可用 ----
  {
    name: 'glider',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'bool', fallback: false }],
    since: '1.21.2+',
    needsSource: true,
  },
  {
    name: 'enchantable',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'int', fallback: 1, min: 1 }],
    since: '1.21.2+',
    needsSource: true,
  },
  {
    name: 'tooltip_style',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'key', required: true }],
    since: '1.21.2+',
    needsSource: true,
  },
  {
    name: 'use_cooldown',
    behaviors: COPY_ADD_REMOVE,
    fields: [
      { key: 'seconds', kind: 'decimal', fallback: 1, min: 0 },
      { key: 'group', kind: 'key' },
    ],
    since: '1.21.2+',
    needsSource: true,
  },
  { name: 'damage_resistant', behaviors: COPY_REMOVE, fields: [], since: '1.21.2+', needsSource: true },

  // ---- 1.21.4 起可用 ----
  {
    name: 'custom_model_data_component',
    behaviors: COPY_REMOVE,
    fields: [],
    since: '1.21.4+',
    needsSource: true,
  },
  {
    name: 'item_model',
    behaviors: COPY_ADD_REMOVE,
    fields: [{ key: 'value', kind: 'key', required: true }],
    since: '1.21.4+',
    needsSource: true,
  },
];

const BY_NAME = new Map(RESULT_PROCESSOR_COMPONENTS.map((spec) => [spec.name, spec]));

/** 内置组件的规格；清单外的组件名（其它插件注册的）返回 undefined。 */
export function getComponentSpec(name: string): ComponentSpec | undefined {
  return BY_NAME.get(name);
}

export function isKnownBehavior(type: string): type is BehaviorId {
  return (BEHAVIORS as readonly string[]).includes(type);
}

/**
 * 这个行为会不会读源物品。
 *
 * copy_from_source 与 merge_source 一律需要源物品；add / set / remove 写的是
 * 配置里的值，不需要。源物品为 null 时（工作台、熔炉配方）需要源物品的行为
 * 会被静默跳过，编辑器据此给出提示。
 */
export function behaviorNeedsSource(type: string): boolean {
  return type === 'copy_from_source' || type === 'merge_source';
}

/** 这个行为读不读 data。copy_from_source / merge_source 的 data 各组件不同。 */
export function behaviorReadsData(type: string): boolean {
  return type === 'add' || type === 'set' || type === 'remove';
}

/** 属性修饰器条目里 operation 的可选值（AttributeModifier.Operation）。 */
export const ATTRIBUTE_OPERATIONS = ['add_number', 'add_scalar', 'multiply_scalar_1'] as const;

/** 属性修饰器条目里 slot 的可选值（EquipmentSlotGroup.getByName）。 */
export const ATTRIBUTE_SLOTS = [
  'any',
  'mainhand',
  'offhand',
  'hand',
  'feet',
  'legs',
  'chest',
  'head',
  'armor',
  'body',
  'saddle',
] as const;

/**
 * 值为脚本表达式：字符串去空白后首尾是一对 <>（ValueProviders.isScriptMarked）。
 * 只认最外层这一对，因此 <a > b> 也算脚本。
 */
export function isScriptValue(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  return text.length >= 2 && text.startsWith('<') && text.endsWith('>');
}

/** 取出脚本表达式的源码（去掉最外层 <>）。 */
export function scriptSourceOf(raw: string): string {
  const text = raw.trim();
  return text.slice(1, -1).trim();
}
