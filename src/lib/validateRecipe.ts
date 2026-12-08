import { getRecipeType } from '../data/recipeTypes';
import { getTriggerType } from '../data/triggerTypes';
import type {
  ItemPack,
  ItemStackValue,
  RecipeDraft,
  SlotValue,
  TriggerDraft,
  ValidationIssue,
} from '../types/recipe';
import { parseChoice } from './choice';
import { buildShapedShape } from './recipeSerializer';
import { validateScript } from './script/validate';
import {
  ATTRIBUTE_OPERATIONS,
  behaviorNeedsSource,
  getComponentSpec,
  isKnownBehavior,
  isScriptValue,
  scriptSourceOf,
  type FieldSpec,
} from '../data/resultProcessors';

/*
 * 配方 ID 的字符集与插件完全一致：
 * RecipeManager 用 new NamespacedKey(plugin, recipeId) 建 key，Bukkit 先把
 * key 转成小写再校验，key 部分只允许 [a-z0-9_-./]。
 * （CreateCommand 里用的 Key.isValidKey 是同一条规则。）
 *
 * 大小写不敏感：Bukkit 是在转小写之后才校验，所以显式写大写 ID 插件照样接受，
 * 最终 key 是小写的。这里若按小写拒绝，就把插件能加载的配方拦下了。
 */
const RECIPE_ID_PATTERN = /^[a-z0-9_\-./]+$/i;

/**
 * 插件从文件名推导配方 ID 的规则（RecipeManager.deriveRecipeName）。
 *
 * 与插件逐行一致：取相对 recipes 目录的路径 → 反斜杠换成正斜杠 → 减号换成
 * 下划线 → 去掉最后一个点之后的扩展名 → 转小写。
 *
 * Web 只处理单层文件名（不建子目录），所以不涉及路径分隔符那一段。
 */
export function deriveRecipeIdFromFileName(fileName: string): string {
  const name = fileName.trim().replace(/\\/g, '/').replace(/-/g, '_');
  const lastDot = name.lastIndexOf('.');
  const base = lastDot === -1 ? name : name.slice(0, lastDot);
  return base.toLowerCase();
}

/**
 * 这份配方在插件里实际生效的 ID。
 * 写了 recipe_id 就用它，否则用文件名按插件规则推导出来的那个。
 * 界面要显示这个值：用户以为的 ID 和插件真正用的 ID 可能不一样
 * （例如 My-Recipe.yml 实际是 my_recipe）。
 */
export function effectiveRecipeId(draft: Pick<RecipeDraft, 'fileName' | 'recipeId'>): string {
  const explicit = draft.recipeId.trim();
  // 显式 ID 也会被 Bukkit 转成小写
  if (explicit) return explicit.toLowerCase();
  return deriveRecipeIdFromFileName(draft.fileName);
}

/**
 * 文件名不写 recipe_id 时，插件推导出来的 ID 能不能用。
 *
 * 推导本身会把减号换成下划线并转小写，所以「大写 / 减号」并不是问题；
 * 真正会让插件加载失败的是推导结果为空，或含有 NamespacedKey 不接受的字符
 * （空格、中文、其它标点）。
 * 为 false 时必须显式填写 recipe_id。
 * 校验与界面共用这一个判断，避免两边规则漂移。
 */
export function fileNameUsableAsRecipeId(fileName: string): boolean {
  const derived = deriveRecipeIdFromFileName(fileName);
  return derived.length > 0 && RECIPE_ID_PATTERN.test(derived);
}

/** 收集草稿里出现的所有材料，用于引用完整性检查。 */
function allChoices(draft: RecipeDraft): SlotValue[] {
  return [
    ...draft.grid,
    ...draft.shapelessIngredients,
    draft.ingredient,
    draft.base,
    draft.addition,
    draft.template,
    draft.brewingInput,
  ];
}

/**
 * 这份产物能不能出门。
 *
 * 所有导出出口都问这一个函数，不各自写 `issues.some(...)`：
 * 历史上出过两次同类问题 —— 先是触发器视图的下载按钮没接校验，
 * 后是两个视图的「复制到剪贴板」绕过了下载才有的闸门。
 * 根因都是判定被复制了三四份，改一处漏其余。
 *
 * 判定本身很简单（有 error 就不许出门），值钱的是只有一处。
 * scripts/verify-export-gate.mjs 断言每个导出出口都引用它。
 */
export function canExport(issues: ValidationIssue[]): boolean {
  return !issues.some((issue) => issue.severity === 'error');
}

/**
 * 校验草稿是否能被 Craftorithm 正常加载。
 * error 表示导出后插件一定报错；warning 表示能加载但结果可能不是用户想要的。
 *
 * itemPacks 用于检查 item_pack: 引用的组是否真的定义过。
 */
export function validateDraft(draft: RecipeDraft, itemPacks: ItemPack[] = []): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const layout = getRecipeType(draft.type).layout;

  const fileBase = draft.fileName.trim().replace(/\.yml$/, '');
  const recipeId = draft.recipeId.trim();
  if (!fileBase) {
    issues.push({ severity: 'error', key: 'issue.fileNameEmpty' });
  }

  /*
   * 插件 RecipeManager.parseRecipeFromConfig：没有 recipe_id 时用文件名推导出的
   * 名字当配方 ID，再交给 new NamespacedKey(plugin, id)。推导结果含有 key 不
   * 接受的字符时插件会在建 key 时抛异常，所以这是 error 而非 warning。
   * 补上 recipe_id 后文件名就只是个文件名，不再影响加载。
   */
  if (!fileNameUsableAsRecipeId(draft.fileName) && fileBase && !recipeId) {
    issues.push({ severity: 'error', key: 'issue.fileNameNeedsRecipeId' });
  }
  if (recipeId && !RECIPE_ID_PATTERN.test(recipeId)) {
    issues.push({ severity: 'error', key: 'issue.recipeIdPattern' });
  }

  /*
   * 纹饰配方的成品由模板 + 材料 + 纹样决定：SmithingTrimRecipeParser 从不读
   * result（实测），所以这里不能要求它，否则会拦住插件完全能加载的配方。
   */
  const needsResult = draft.type !== 'vanilla_smithing_trim';
  if (!draft.result) {
    if (needsResult) {
      issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.resultMissing' });
    }
  } else if (draft.result.kind !== 'item') {
    // 成品必须是具体物品，插件用 matchItem 解析，标签与物品组无法产出唯一物品
    issues.push({ severity: 'error', key: 'issue.resultMustBeItem' });
  }

  switch (layout) {
    case 'shaped': {
      const filled = draft.grid.filter((slot) => slot !== null).length;
      if (filled === 0) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.gridEmpty' });
      } else {
        const { ingredients } = buildShapedShape(draft.grid);
        if (Object.keys(ingredients).length > 9) {
          issues.push({ severity: 'error', key: 'issue.gridTooManyKinds' });
        }
      }
      break;
    }
    case 'shapeless': {
      const filled = draft.shapelessIngredients.filter((slot) => slot !== null).length;
      if (filled === 0) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.shapelessEmpty' });
      }
      if (filled > 9) {
        issues.push({ severity: 'error', key: 'issue.shapelessTooMany' });
      }
      break;
    }
    case 'smelting': {
      if (!draft.ingredient) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.smeltingIngredient' });
      }
      if (draft.cookingTime <= 0) {
        issues.push({ severity: 'error', key: 'issue.cookingTime' });
      }
      if (draft.exp < 0) {
        issues.push({ severity: 'error', key: 'issue.expNegative' });
      }
      break;
    }
    case 'stonecutting': {
      if (!draft.ingredient) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.stonecuttingIngredient' });
      }
      break;
    }
    case 'smithing': {
      if (!draft.base) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.smithingBase' });
      }
      if (!draft.addition) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.smithingAddition' });
      }
      if (!draft.template) {
        issues.push({ severity: 'warning', kind: 'incomplete', key: 'issue.smithingTemplate' });
      }
      if (draft.type === 'vanilla_smithing_trim' && !draft.trimPattern.trim()) {
        issues.push({ severity: 'error', key: 'issue.trimPattern' });
      }
      break;
    }
    case 'brewing': {
      if (!draft.brewingInput) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.brewingInput' });
      }
      if (!draft.ingredient) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.brewingIngredient' });
      }
      break;
    }
    case 'anvil': {
      if (!draft.base) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.anvilBase' });
      }
      if (!draft.addition) {
        issues.push({ severity: 'error', kind: 'incomplete', key: 'issue.anvilAddition' });
      }
      if (draft.costLevel < 0) {
        issues.push({ severity: 'error', key: 'issue.costLevelNegative' });
      }
      break;
    }
  }

  // ---- 1.16.x 新增的配方键 ----
  issues.push(...validateWorldConditions(draft));
  issues.push(...validateRemainders(draft, packNamesOf(itemPacks)));
  issues.push(...validateResultProcessors(draft));

  // 引用的物品组必须已定义，否则插件加载时会抛 RecipeLoadException
  const packNames = new Set(itemPacks.map((pack) => pack.name));
  const missing = new Set<string>();
  for (const choice of allChoices(draft)) {
    if (choice?.kind === 'item_pack' && !packNames.has(choice.id)) {
      missing.add(choice.id);
    }
  }
  for (const name of missing) {
    issues.push({ severity: 'warning', key: 'issue.packUndefined', params: { name } });
  }

  // 酿造的输入与材料只支持具体物品：插件用 ItemIdRecipeChoiceParser 解析
  if (layout === 'brewing') {
    for (const [slot, key] of [
      [draft.brewingInput, 'issue.brewingTagInput'],
      [draft.ingredient, 'issue.brewingTagIngredient'],
    ] as const) {
      if (slot && slot.kind === 'tag') {
        issues.push({ severity: 'warning', key });
      }
    }
  }

  return issues;
}

const PACK_NAME_PATTERN = /^[a-z0-9_\-]+$/;

function packNamesOf(itemPacks: ItemPack[]): Set<string> {
  return new Set(itemPacks.map((pack) => pack.name));
}

/**
 * 世界条件（world_conditions）校验。
 *
 * 插件 WorldConditionParser：键必须是注册表里的条件名，值不能为空；
 * 解析失败时配方在所有世界都不可用（宁可全禁也不放行），因此这里按 error 报。
 * 条件名清单来自 WorldConditionRegistry 的内置注册，其它插件可再扩展。
 */
const WORLD_CONDITION_KEYS = new Set([
  'name',
  'time',
  'difficulty',
  'weather',
  'environment',
  'moon_phase',
]);

const WORLD_CONDITION_ENUMS: Record<string, string[]> = {
  difficulty: ['peaceful', 'easy', 'normal', 'hard'],
  weather: ['clear', 'rain', 'thunder'],
  environment: ['normal', 'nether', 'the_end', 'custom'],
};

/**
 * IntRanges 接受的写法：整数、{ min, max }（可只写一边）、或两者的列表。
 *
 * 逐条对应插件 IntRanges.collect / parseRange / readBound：
 * - 列表为空 → 「requires at least one value」
 * - 映射里出现 min / max 以外的键 → 「only supports 'min' and 'max'」
 * - 两个键都缺 → 「requires at least one of 'min' and 'max'」
 * - min > max → 「has min (x) greater than max (y)」
 * - 边界不是整数（浮点、字符串）→ 「must be an integer」
 * 以上任何一条都会让配方在所有世界都不可用，因此按 error 报。
 */
function intRangeProblem(value: unknown): 'empty' | 'key' | 'bounds' | 'order' | 'type' | null {
  if (Array.isArray(value)) {
    if (value.length === 0) return 'empty';
    for (const item of value) {
      const problem = intRangeProblem(item);
      if (problem) return problem;
    }
    return null;
  }
  if (typeof value === 'number') return Number.isInteger(value) ? null : 'type';
  if (value && typeof value === 'object') {
    const bounds = value as Record<string, unknown>;
    const keys = Object.keys(bounds);
    if (keys.length === 0) return 'bounds';
    for (const key of keys) {
      if (key !== 'min' && key !== 'max') return 'key';
    }
    for (const key of keys) {
      if (bounds[key] !== null && !Number.isInteger(bounds[key])) return 'type';
    }
    const min = typeof bounds.min === 'number' ? bounds.min : null;
    const max = typeof bounds.max === 'number' ? bounds.max : null;
    if (min === null && max === null) return 'bounds';
    // 缺一边时插件用 Integer.MIN_VALUE / MAX_VALUE 顶上，不会越界
    if (min !== null && max !== null && min > max) return 'order';
    return null;
  }
  return 'type';
}

/** IntRange 的合法取值范围，用于在界面上给出越界提示（插件本身不检查）。 */
const WORLD_CONDITION_RANGES: Record<string, { min: number; max: number }> = {
  time: { min: 0, max: 23999 },
  moon_phase: { min: 0, max: 7 },
};

function validateWorldConditions(draft: RecipeDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const section = draft.worldConditions;
  if (!section) return issues;

  for (const [key, value] of Object.entries(section)) {
    if (!WORLD_CONDITION_KEYS.has(key)) {
      issues.push({
        severity: 'error',
        key: 'issue.worldConditionUnknown',
        params: { name: key },
      });
      continue;
    }
    if (value === null || value === undefined) {
      issues.push({ severity: 'error', key: 'issue.worldConditionEmpty', params: { name: key } });
      continue;
    }
    if (key === 'time' || key === 'moon_phase') {
      const problem = intRangeProblem(value);
      if (problem) {
        issues.push({
          severity: 'error',
          key: `issue.worldConditionRange.${problem}` as ValidationIssue['key'],
          params: { name: key },
        });
        continue;
      }
      // 越界不是加载错误：写错只会永远匹配不上，按 warning 提醒
      const range = WORLD_CONDITION_RANGES[key];
      const numbers: number[] = [];
      const collect = (node: unknown) => {
        if (Array.isArray(node)) node.forEach(collect);
        else if (typeof node === 'number') numbers.push(node);
        else if (node && typeof node === 'object') {
          const bounds = node as Record<string, unknown>;
          if (typeof bounds.min === 'number') numbers.push(bounds.min);
          if (typeof bounds.max === 'number') numbers.push(bounds.max);
        }
      };
      collect(value);
      if (numbers.some((n) => n < range.min || n > range.max)) {
        issues.push({
          severity: 'warning',
          key: 'issue.worldConditionOutOfRange',
          params: { name: key, min: range.min, max: range.max },
        });
      }
      continue;
    }
    // 文本类条件：单值或列表，元素都要是非空字符串（ConditionValues.readStringList）
    const list = Array.isArray(value) ? value : [value];
    if (list.length === 0) {
      issues.push({ severity: 'error', key: 'issue.worldConditionEmpty', params: { name: key } });
      continue;
    }
    const allowed = WORLD_CONDITION_ENUMS[key];
    for (const item of list) {
      if (typeof item !== 'string' || item.trim() === '') {
        issues.push({ severity: 'error', key: 'issue.worldConditionValue', params: { name: key } });
        break;
      }
      if (allowed && !allowed.includes(item.toLowerCase())) {
        issues.push({
          severity: 'error',
          key: 'issue.worldConditionEnum',
          params: { name: key, value: item, allowed: allowed.join(' / ') },
        });
        break;
      }
    }
  }
  return issues;
}

/** remainders 里 ingredient 的写法与配方材料一致。 */
function parseRemainderIngredient(raw: unknown): ItemStackValue | null {
  return typeof raw === 'string' ? parseChoice(raw) : null;
}

const REMAINDER_ACTIONS = new Set(['damage', 'replace', 'keep']);

/**
 * 合成剩余材料（remainders）校验。
 *
 * 插件 RemainderManager / RemainderRule.fromConfig：只支持工作台配方（有序 /
 * 无序），其它类型写了会打警告并整段忽略；每条规则 ingredient 必须能解析，
 * action 必须是已注册的动作（内置 damage / replace / keep），其余字段按动作
 * 各自的要求读。配错了插件只是跳过这一条规则，因此按 warning 报。
 *
 * 同一条规则里 ingredient 之外的字段不做校验：其它插件可以注册自定义动作
 * 并读自己的字段，编辑器不能替它们判对错。
 */
function validateRemainders(draft: RecipeDraft, packNames: Set<string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const rules = draft.remainders;
  if (!rules || rules.length === 0) return issues;

  const layout = getRecipeType(draft.type).layout;
  if (layout !== 'shaped' && layout !== 'shapeless') {
    issues.push({ severity: 'warning', key: 'issue.remaindersUnsupported' });
    return issues;
  }

  for (const rule of rules) {
    const action = rule.action.toLowerCase();
    if (!REMAINDER_ACTIONS.has(action)) {
      issues.push({
        severity: 'warning',
        key: 'issue.remainderAction',
        params: { name: rule.action || '（空）' },
      });
      continue;
    }
    const ingredient = parseRemainderIngredient(rule.ingredient);
    if (!ingredient) {
      issues.push({ severity: 'warning', key: 'issue.remainderIngredient' });
      continue;
    }
    if (ingredient.kind === 'item_pack' && !packNames.has(ingredient.id)) {
      issues.push({ severity: 'warning', key: 'issue.packUndefined', params: { name: ingredient.id } });
    }
    if (action === 'damage') {
      const damage = rule.damage;
      if (typeof damage !== 'number' || !Number.isInteger(damage) || damage <= 0) {
        issues.push({ severity: 'warning', key: 'issue.remainderDamage' });
      }
    }
    if (action === 'replace') {
      // ReplaceRemainderAction 用 matchItem 取物品：标签与物品组解析不出唯一物品
      const parsed = parseRemainderIngredient(rule.item);
      if (!parsed || parsed.kind !== 'item') {
        issues.push({ severity: 'warning', key: 'issue.remainderReplaceItem' });
      }
    }
  }
  return issues;
}

/*
 * 成品处理器（result_processors）校验。
 *
 * 插件 ResultProcessorManager 对每个动作的失败都是「跳过这一条」：
 * 未知组件、缺 type、不支持的行为、data 不合法都只打警告，整条配方照常加载。
 * 因此这里统一按 warning 报，唯一的 error 是「处理器写在了插件不读它的配方上」。
 */

/** 这类配方合成时没有源物品，copy_from_source / merge_source 会被静默跳过。 */
function recipeTypeHasSourceItem(type: RecipeDraft['type']): boolean {
  switch (type) {
    case 'vanilla_shaped':
    case 'vanilla_shapeless':
    // 营火走 BlockCookEvent，插件传的是 null（熔炉走 FurnaceSmeltEvent，传输入物品）
    case 'vanilla_smelting_campfire':
      return false;
    default:
      return true;
  }
}

/** 组件的 data 字段是否缺失。脚本值不算缺失：插件会编译它。 */
function fieldMissing(data: Record<string, unknown> | null | undefined, field: FieldSpec): boolean {
  const raw = data ? data[field.key] : undefined;
  if (raw === undefined || raw === null) return true;
  if (field.kind === 'textList' || field.kind === 'attributeList') {
    return !Array.isArray(raw) || raw.length === 0;
  }
  if (field.kind === 'enchantList' || field.kind === 'pdcEntries') {
    return typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw as object).length === 0;
  }
  return false;
}

/** 文本类字段：值必须是字符串；写成数字 / 列表时插件读不到。 */
function fieldTypeProblem(data: Record<string, unknown>, field: FieldSpec): string | null {
  const raw = data[field.key];
  if (raw === undefined || raw === null) return null;
  switch (field.kind) {
    case 'text':
    case 'key':
      return typeof raw === 'string' ? null : field.key;
    case 'int':
      return typeof raw === 'number' && Number.isInteger(raw) ? null : field.key;
    case 'decimal':
      return typeof raw === 'number' && Number.isFinite(raw) ? null : field.key;
    case 'bool':
      return typeof raw === 'boolean' ? null : field.key;
    case 'enum':
      if (typeof raw !== 'string') return field.key;
      return field.options && !field.options.includes(raw.toUpperCase()) ? field.key : null;
    case 'textList':
      if (!Array.isArray(raw)) return field.key;
      return raw.every((item) => typeof item === 'string') ? null : field.key;
    case 'attributeList':
      if (!Array.isArray(raw)) return field.key;
      return raw.every((item) => !!item && typeof item === 'object' && !Array.isArray(item))
        ? null
        : field.key;
    default:
      return null;
  }
}

/**
 * 属性修饰器条目（attributes 的 value 列表项）。
 * 插件 parseAttribute：attribute 必填且要在注册表里，operation 与 slot 不合法时
 * 整条跳过。注册表内容随版本变化，编辑器只能检查写没写、枚举值对不对。
 */
function validateAttributeEntry(entry: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const name = typeof entry.attribute === 'string' ? entry.attribute.trim() : '';
  if (!name) {
    issues.push({ severity: 'warning', key: 'issue.processorAttributeMissing' });
    return issues;
  }
  const operation = typeof entry.operation === 'string' ? entry.operation.toLowerCase() : '';
  if (operation && !(ATTRIBUTE_OPERATIONS as readonly string[]).includes(operation)) {
    issues.push({
      severity: 'warning',
      key: 'issue.processorAttributeOperation',
      params: { value: operation, allowed: ATTRIBUTE_OPERATIONS.join(' / ') },
    });
  }
  if (entry.amount !== undefined && entry.amount !== null && typeof entry.amount !== 'number') {
    issues.push({ severity: 'warning', key: 'issue.processorAttributeAmount', params: { name } });
  }
  return issues;
}

/** 校验一个动作里的脚本表达式：插件编译失败时降级为默认值。 */
function validateScriptValues(
  componentName: string,
  value: unknown,
  issues: ValidationIssue[],
): void {
  if (!isScriptValue(value)) return;
  const source = scriptSourceOf(value);
  if (!source) {
    issues.push({
      severity: 'warning',
      key: 'issue.processorScriptEmpty',
      params: { name: componentName },
    });
    return;
  }
  const result = validateScript(source, { context: 'action', knownVariables: SCRIPT_VALUE_VARIABLES });
  for (const issue of result.issues) {
    if (issue.severity !== 'error') continue;
    issues.push({
      severity: 'warning',
      key: 'issue.processorScriptInvalid',
      params: { name: componentName, detail: issue.key },
    });
    break;
  }
}

/** 脚本值里可用的变量（ScriptedValue 注入）。 */
const SCRIPT_VALUE_VARIABLES = ['player', 'source_item', 'result_item', 'server', 'recipe_manager', 'item_manager'];

function validateResultProcessors(draft: RecipeDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const processors = draft.resultProcessors;
  if (!processors || Object.keys(processors).length === 0) return issues;

  const hasSource = recipeTypeHasSourceItem(draft.type);

  for (const [componentName, raw] of Object.entries(processors)) {
    const spec = getComponentSpec(componentName);
    if (!spec) {
      // 其它插件注册的组件：插件不认识时只打警告并跳过，原样保留
      issues.push({
        severity: 'warning',
        key: 'issue.processorUnknownComponent',
        params: { name: componentName },
      });
    }

    const actions = Array.isArray(raw) ? raw : [raw];
    if (Array.isArray(raw) && raw.length === 0) {
      issues.push({
        severity: 'warning',
        key: 'issue.processorEmptyList',
        params: { name: componentName },
      });
      continue;
    }

    for (const action of actions) {
      const type = action.type.trim();
      if (!type) {
        issues.push({
          severity: 'warning',
          key: 'issue.processorTypeMissing',
          params: { name: componentName },
        });
        continue;
      }
      if (spec && !isKnownBehavior(type)) {
        issues.push({
          severity: 'warning',
          key: 'issue.processorUnknownBehavior',
          params: { name: componentName, type },
        });
        continue;
      }
      if (spec && !spec.behaviors.includes(type as never)) {
        issues.push({
          severity: 'warning',
          key: 'issue.processorBehaviorUnsupported',
          params: { name: componentName, type, allowed: spec.behaviors.join(' / ') },
        });
        continue;
      }
      if (behaviorNeedsSource(type) && !hasSource) {
        issues.push({
          severity: 'warning',
          key: 'issue.processorNeedsSource',
          params: { name: componentName, type },
        });
      }
      if (!spec) continue;

      const data = action.data ?? null;
      if (type === 'add' || type === 'set') {
        for (const field of spec.fields) {
          const isRequired = field.required === true;
          // textList / enchantList / pdcEntries / attributeList 的 value 在
          // add / set 时都必填；remove 时是可选的「只删这些」
          if ((isRequired || field.kind !== 'key' || field.key === 'value') && fieldMissing(data, field)) {
            if (isRequired || field.kind === 'enchantList' || field.kind === 'pdcEntries') {
              issues.push({
                severity: 'warning',
                key: 'issue.processorFieldMissing',
                params: { name: componentName, type, field: field.key },
              });
            }
          }
          if (data) {
            const bad = fieldTypeProblem(data, field);
            if (bad) {
              issues.push({
                severity: 'warning',
                key: 'issue.processorFieldType',
                params: { name: componentName, field: bad },
              });
            }
            validateScriptValues(componentName, data[field.key], issues);
            if (field.kind === 'textList' && Array.isArray(data[field.key])) {
              for (const line of data[field.key] as unknown[]) {
                validateScriptValues(componentName, line, issues);
              }
            }
            if (field.kind === 'attributeList' && Array.isArray(data[field.key])) {
              for (const entry of data[field.key] as unknown[]) {
                if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                  issues.push(...validateAttributeEntry(entry as Record<string, unknown>));
                  validateScriptValues(componentName, (entry as Record<string, unknown>).amount, issues);
                }
              }
            }
          }
        }
      }
      // remove：写不写 data 都能用（不写即清空），只有写了才检查形状
      if (type === 'remove' && data) {
        const value = data.value;
        if (value !== undefined && value !== null && !Array.isArray(value)) {
          issues.push({
            severity: 'warning',
            key: 'issue.processorFieldType',
            params: { name: componentName, field: 'value' },
          });
        }
      }
      if (type === 'copy_from_source' || type === 'merge_source') {
        // 只有 PDC 的 copy / merge 会读 key 与 type
        if (componentName === 'custom_persistent_data' && data) {
          for (const key of ['key', 'type']) {
            if (data[key] !== undefined && data[key] !== null && typeof data[key] !== 'string') {
              issues.push({
                severity: 'warning',
                key: 'issue.processorFieldType',
                params: { name: componentName, field: key },
              });
            }
          }
        }
      }
    }
  }
  return issues;
}

/** 校验物品组集合能否被 item_packs.yml 正确加载。 */
export function validateItemPacks(packs: ItemPack[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();

  for (const pack of packs) {
    const name = pack.name.trim();
    if (!name) {
      issues.push({ severity: 'error', key: 'issue.packNameEmpty' });
      continue;
    }
    if (seen.has(name)) {
      issues.push({ severity: 'error', key: 'issue.packNameDuplicate', params: { name } });
    }
    seen.add(name);

    if (!PACK_NAME_PATTERN.test(name)) {
      issues.push({ severity: 'warning', key: 'issue.packNamePattern', params: { name } });
    }
    if (pack.items.length === 0) {
      // 插件 reloadItemPacks 会跳过空列表，等同于这个组不存在
      // 刚新建的组必然是空的，这是「还没填」而不是「填错了」
      issues.push({
        severity: 'error',
        kind: 'incomplete',
        key: 'issue.packItemsEmpty',
        params: { name },
      });
    }
    /*
     * 组内全是 tag: / item_pack: 且都解析不出任何物品时，插件仍会建出这个组，
     * 只是 items() 为空；这不算错，由上面的引用完整性检查负责。
     */
  }

  /*
   * 物品组引用完整性（1.16.x 的 ItemPackLoader）。
   *
   * 插件支持组内写 tag: 与 item_pack:：tag 展开成标签成员，item_pack 递归并入
   * 目标组的物品。加载失败的三种情形都是「整组不加载」，因此按 error 报：
   * - 引用了不存在的组
   * - 引用成环（含自引用）
   * - 依赖的组本身加载失败（会连带失败，由上面两条的自然结果覆盖）
   */
  const defined = new Set(
    packs.map((pack) => pack.name.trim()).filter((packName) => packName !== ''),
  );
  const refs = new Map<string, string[]>();
  for (const pack of packs) {
    const packName = pack.name.trim();
    if (!packName) continue;
    refs.set(
      packName,
      pack.items
        .filter((item) => item.kind === 'item_pack')
        .map((item) => item.id)
        .filter((id) => id !== packName),
    );
  }

  for (const pack of packs) {
    const packName = pack.name.trim();
    if (!packName) continue;
    for (const item of pack.items) {
      if (item.kind !== 'item_pack') continue;
      if (item.id === packName) {
        issues.push({ severity: 'error', key: 'issue.packSelfReference', params: { name: packName } });
        continue;
      }
      if (!defined.has(item.id)) {
        issues.push({
          severity: 'error',
          key: 'issue.packReferenceMissing',
          params: { name: packName, target: item.id },
        });
      }
    }
  }

  // 环检测：沿引用走，途中回到走过的组即成环
  const state = new Map<string, 'visiting' | 'done'>();
  const walk = (packName: string, trail: string[]): string[] | null => {
    const current = state.get(packName);
    if (current === 'done') return null;
    if (current === 'visiting') return [...trail, packName];
    state.set(packName, 'visiting');
    for (const target of refs.get(packName) ?? []) {
      if (!refs.has(target)) continue;
      const found = walk(target, [...trail, packName]);
      if (found) return found;
    }
    state.set(packName, 'done');
    return null;
  };
  for (const packName of refs.keys()) {
    const cycle = walk(packName, []);
    if (cycle) {
      issues.push({
        severity: 'error',
        key: 'issue.packCycle',
        params: { name: cycle.join(' → ') },
      });
      // 一条环只报一次：环上每个节点都已被标成 done
      break;
    }
  }

  return issues;
}

const TRIGGER_ID_PATTERN = /^[a-z0-9_\-]+$/;

/**
 * 把脚本里的 error 级问题提到触发器校验里。
 *
 * 脚本编辑器自己会在下方列出这些错误，但那只是编辑器内部的显示；
 * 导出决策读的是 validateTriggers。两边不接通的话，界面会一边说
 * 「有 3 处语法错误」一边允许下载，错误脚本原样写进 YAML——服主上线后
 * 触发器静默失效，而插件不会告诉他是哪一行拼错了。
 *
 * 只提 error（未知函数、参数个数不符、括号或 endif 不配对）。
 * warning 是语义可疑、info 是无法静态确定的东西（例如未知事件变量），
 * 这两类不拦导出，否则会把「写得不常见」误判成「写错了」。
 */
function scriptErrors(
  trigger: TriggerDraft,
  lines: string[],
  context: 'condition' | 'action',
  knownVariables: string[] | undefined,
): ValidationIssue[] {
  const source = lines.join('\n');
  if (!source.trim()) return [];

  const name = trigger.id.trim();
  /*
   * 条件必须带上组合方式：script 模式下 if / return / endif 是合法写法，
   * 不传就按默认的 and 模式判，整段块语法会被误报成语法错误。
   */
  return validateScript(source, {
    context,
    knownVariables,
    conditionMode: context === 'condition' ? trigger.conditionMode : undefined,
  })
    .issues.filter((issue) => issue.severity === 'error')
    .map((issue) => ({
      severity: 'error' as const,
      key: context === 'condition' ? 'issue.triggerConditionScript' : 'issue.triggerActionScript',
      params: { name, line: issue.line },
    }));
}

/** 校验触发器集合能否被 TriggerManager 正确加载。 */
export function validateTriggers(triggers: TriggerDraft[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();

  for (const trigger of triggers) {
    const name = trigger.id.trim();
    if (!name) {
      issues.push({ severity: 'error', key: 'issue.triggerIdEmpty' });
      continue;
    }
    if (seen.has(name)) {
      issues.push({ severity: 'error', key: 'issue.triggerIdDuplicate', params: { name } });
    }
    seen.add(name);

    if (!TRIGGER_ID_PATTERN.test(name)) {
      issues.push({ severity: 'warning', key: 'issue.triggerIdPattern', params: { name } });
    }
    if (!trigger.type.trim()) {
      issues.push({
        severity: 'error',
        kind: 'incomplete',
        key: 'issue.triggerTypeMissing',
        params: { name },
      });
    }
    if (trigger.actions.filter((line) => line.trim()).length === 0) {
      issues.push({
        severity: 'warning',
        kind: 'incomplete',
        key: 'issue.triggerNoActions',
        params: { name },
      });
    }
    if (trigger.cooldown < 0) {
      issues.push({ severity: 'error', key: 'issue.triggerCooldownNegative', params: { name } });
    }

    /*
     * 脚本语法错误。
     * conditionMode 为 'and' 时每行是独立条件，为 'script' 时整块是一段脚本，
     * 但两种写法在 crypticlib 那边都要能解析，因此校验口径一致。
     */
    const knownVariables = getTriggerType(trigger.type)?.variables;
    issues.push(...scriptErrors(trigger, trigger.conditions, 'condition', knownVariables));
    issues.push(...scriptErrors(trigger, trigger.actions, 'action', knownVariables));
  }

  return issues;
}

export function hasBlockingError(issues: ValidationIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}
