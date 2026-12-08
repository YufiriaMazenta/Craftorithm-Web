/**
 * 槽位数量规则的断言脚本。
 *
 * 用 scripts/run-recipe-draft-check.mjs 跑（编译 + 补扩展名 + 执行）。
 *
 * 覆盖的规则：数量只在部分槽位有意义（成品、铁砧输入），
 * 换配方类型时槽位对象会被搬到新字段上，因此数量必须按新类型重算；
 * 另外任何来源的数量都要夹进 1..64。
 */

import { clampAmount, MAX_AMOUNT, makeItem, parseChoice, choiceToString } from '../src/lib/choice';
import { changeDraftType, createDraft, normalizeAmounts } from '../src/lib/recipeDraft';
import { allowsAmount, normalizeSlotAmount, readSlot } from '../src/lib/slotAddress';
import { parseRecipeYaml, parseTriggersYaml, parseItemPacksYaml } from '../src/lib/recipeParser';
import { draftToConfigObject, triggersToYaml } from '../src/lib/recipeSerializer';
import {
  deriveRecipeIdFromFileName,
  effectiveRecipeId,
  fileNameUsableAsRecipeId,
  validateDraft,
  validateItemPacks,
  validateTriggers,
} from '../src/lib/validateRecipe';
import { getComponentSpec, isScriptValue } from '../src/data/resultProcessors';
import { invalidationsOnTypeChange } from '../src/lib/typeChangeNotice';
import { resolveTagItems, tagContentsReady } from '../src/lib/tagContents';
import type { RecipeDraft, RecipeTypeId } from '../src/types/recipe';

let failed = 0;
let passed = 0;

function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`FAIL ${name}\n  expected ${e}\n  actual   ${a}`);
  }
}

/** 造一个指定类型的草稿，并把若干槽位设成给定数量。 */
function draftWith(
  type: RecipeTypeId,
  fields: Partial<Record<'result' | 'base' | 'addition' | 'ingredient', number>>,
): RecipeDraft {
  const draft = createDraft(type);
  for (const [key, amount] of Object.entries(fields)) {
    (draft as unknown as Record<string, unknown>)[key] = makeItem('minecraft:spruce_planks', amount as number);
  }
  return draft;
}

const amountOf = (draft: RecipeDraft, key: 'result' | 'base' | 'addition' | 'ingredient') =>
  draft[key]?.amount ?? null;

// ---------- clampAmount ----------
check('clamp: 上限 64', MAX_AMOUNT, 64);
check('clamp: 100000 夹到 64', clampAmount(100000), 64);
check('clamp: 0 回落 1', clampAmount(0), 1);
check('clamp: 负数回落 1', clampAmount(-5), 1);
check('clamp: 小数截断', clampAmount(2.7), 2);
check('clamp: NaN 回落 1', clampAmount(Number.NaN), 1);
check('clamp: 合法值不动', clampAmount(16), 16);

// ---------- allowsAmount 规则 ----------
const anvil = createDraft('anvil');
const furnace = createDraft('vanilla_smelting_blast');
check('allows: 铁砧 base 允许', allowsAmount(anvil, { kind: 'field', key: 'base' }), true);
check('allows: 铁砧 addition 允许', allowsAmount(anvil, { kind: 'field', key: 'addition' }), true);
check('allows: 高炉 ingredient 不允许', allowsAmount(furnace, { kind: 'field', key: 'ingredient' }), false);
check('allows: result 恒允许', allowsAmount(furnace, { kind: 'field', key: 'result' }), true);
check('allows: 网格槽位不允许', allowsAmount(createDraft('vanilla_shaped'), { kind: 'grid', index: 4 }), false);

// ---------- normalizeSlotAmount ----------
check(
  'normalize: 不允许数量的槽位强制 1',
  normalizeSlotAmount(furnace, { kind: 'field', key: 'ingredient' }, makeItem('minecraft:stone', 64))?.amount,
  1,
);
check(
  'normalize: 允许数量的槽位夹到上限',
  normalizeSlotAmount(anvil, { kind: 'field', key: 'base' }, makeItem('minecraft:stone', 100000))?.amount,
  64,
);
check(
  'normalize: 无需修改时返回原引用',
  (() => {
    const value = makeItem('minecraft:stone', 8);
    return normalizeSlotAmount(anvil, { kind: 'field', key: 'base' }, value) === value;
  })(),
  true,
);
check('normalize: 空槽位保持空', normalizeSlotAmount(anvil, { kind: 'field', key: 'base' }, null), null);

// ---------- 换类型：截图里那条路径 ----------
// 铁砧 base 设 64 → 切高炉：ingredient 在熔炉布局下不读数量，必须回到 1
check(
  '换类型: 铁砧 base 64 → 高炉 ingredient 为 1',
  amountOf(changeDraftType(draftWith('anvil', { base: 64 }), 'vanilla_smelting_blast'), 'ingredient'),
  1,
);
// 锻造台的 base 同样不读数量，即使字段名和铁砧一样
check(
  '换类型: 铁砧 base 64 → 锻造台 base 为 1',
  amountOf(changeDraftType(draftWith('anvil', { base: 64 }), 'vanilla_smithing_transform'), 'base'),
  1,
);
check(
  '换类型: 铁砧 addition 64 → 高炉后不残留',
  amountOf(changeDraftType(draftWith('anvil', { addition: 64 }), 'vanilla_smelting_blast'), 'addition'),
  null,
);
// result 恒允许数量，换到任何类型都不该被清掉
for (const type of ['vanilla_shaped', 'vanilla_smelting_blast', 'anvil', 'vanilla_brewing'] as RecipeTypeId[]) {
  check(
    `换类型: result 64 → ${type} 仍是 64`,
    amountOf(changeDraftType(draftWith('vanilla_shapeless', { result: 64 }), type), 'result'),
    64,
  );
}
// 网格：无论怎么切都不带数量
check(
  '换类型: 网格槽位恒为 1',
  (() => {
    const shaped = createDraft('vanilla_shaped');
    shaped.grid[4] = makeItem('minecraft:spruce_planks', 64);
    const toShapeless = changeDraftType(shaped, 'vanilla_shapeless');
    const back = changeDraftType(toShapeless, 'vanilla_shaped');
    return [
      readSlot(toShapeless, { kind: 'shapeless', index: 0 })?.amount ?? null,
      readSlot(back, { kind: 'grid', index: 4 })?.amount ?? null,
    ];
  })(),
  [1, 1],
);
// 铁砧 → 铁砧：同布局同规则，64 必须留住
check(
  '换类型: 铁砧 → 铁砧 base 仍是 64',
  amountOf(changeDraftType(draftWith('anvil', { base: 64 }), 'anvil'), 'base'),
  64,
);
// 高炉 ingredient → 铁砧：允许数量了，但原值是 1，不该凭空变大
check(
  '换类型: 高炉 → 铁砧 base 保持 1',
  amountOf(changeDraftType(draftWith('vanilla_smelting_blast', { ingredient: 1 }), 'anvil'), 'base'),
  1,
);

// ---------- normalizeAmounts 直接调用 ----------
check(
  'normalizeAmounts: 超限的 result 被夹住',
  amountOf(normalizeAmounts(draftWith('anvil', { result: 100000 })), 'result'),
  64,
);
check(
  'normalizeAmounts: 干净草稿返回原引用',
  (() => {
    const draft = draftWith('anvil', { base: 8, result: 2 });
    return normalizeAmounts(draft) === draft;
  })(),
  true,
);

// ---------- 序列化不再泄漏非法数量 ----------
check(
  '序列化: 归一后不带尾部数字',
  (() => {
    const switched = changeDraftType(draftWith('anvil', { base: 64 }), 'vanilla_smelting_blast');
    return switched.ingredient ? choiceToString(switched.ingredient) : null;
  })(),
  'minecraft:spruce_planks',
);

// ---------- 导入 ----------
check(
  '导入: 熔炉 ingredient 的数量被丢弃并给出提示',
  (() => {
    const result = parseRecipeYaml(
      ['type: vanilla_smelting_blast', 'ingredient: minecraft:stone 100000', 'result: minecraft:iron_ingot'].join('\n'),
    );
    if (!result.ok) return `parse-failed:${result.error.key}`;
    return [result.draft.ingredient?.amount ?? null, result.warnings.map((w) => w.key).includes('parse.amountClamped')];
  })(),
  [1, true],
);
check(
  '导入: 超限的 result 夹到 64 并提示',
  (() => {
    const result = parseRecipeYaml(
      ['type: vanilla_smelting_blast', 'ingredient: minecraft:stone', 'result: minecraft:iron_ingot 100000'].join('\n'),
    );
    if (!result.ok) return `parse-failed:${result.error.key}`;
    return [result.draft.result?.amount ?? null, result.warnings.map((w) => w.key).includes('parse.amountClamped')];
  })(),
  [64, true],
);
check(
  '导入: 铁砧 base 的合法数量保留且不提示',
  (() => {
    const result = parseRecipeYaml(
      ['type: anvil', 'base: minecraft:stone 16', 'addition: minecraft:diamond', 'result: minecraft:iron_ingot'].join('\n'),
    );
    if (!result.ok) return `parse-failed:${result.error.key}`;
    return [result.draft.base?.amount ?? null, result.warnings.map((w) => w.key).includes('parse.amountClamped')];
  })(),
  [16, false],
);
check(
  '导入: 合法配方不产生数量提示',
  (() => {
    const result = parseRecipeYaml(
      ['type: vanilla_smelting_blast', 'ingredient: minecraft:stone', 'result: minecraft:iron_ingot 8'].join('\n'),
    );
    if (!result.ok) return `parse-failed:${result.error.key}`;
    return result.warnings.map((w) => w.key).includes('parse.amountClamped');
  })(),
  false,
);
// parseChoice 自己不夹上限：它只负责还原文件内容，归一在 draft 层做
check('导入: parseChoice 保留原始数量', parseChoice('minecraft:stone 100000')?.amount, 100000);

// ---------- 1.16.x 新增的配方键 ----------
/*
 * 这三个键在 1.13.5.2 时还不存在，旧版导入会把它们整段丢掉，导出时也就
 * 写不回去 —— 用户改一个材料，之前配好的世界条件与剩余材料就消失了。
 */
const NEW_KEY_YAML = [
  'type: vanilla_shaped',
  'result: minecraft:diamond_sword',
  'shape:',
  '  - "D"',
  'ingredients:',
  '  D: minecraft:diamond',
  'auto_discover: true',
  'world_conditions:',
  '  name: [world, world_nether]',
  '  time:',
  '    min: 13000',
  '    max: 23000',
  '  difficulty: hard',
  'remainders:',
  '  - ingredient: minecraft:flint_and_steel',
  '    action: damage',
  '    damage: 1',
  '  - ingredient: minecraft:bucket',
  '    action: keep',
].join('\n');

const newKeys = parseRecipeYaml(NEW_KEY_YAML, 'sword.yml');
if (!newKeys.ok) throw new Error('新键配方解析失败: ' + newKeys.error.key);

check('新键: auto_discover 读入', newKeys.draft.autoDiscover, true);
check(
  '新键: world_conditions 原样读入',
  newKeys.draft.worldConditions,
  { name: ['world', 'world_nether'], time: { min: 13000, max: 23000 }, difficulty: 'hard' },
);
check('新键: remainders 原样读入', newKeys.draft.remainders?.length, 2);
check(
  '新键: 导出时三个键都写回',
  (() => {
    const out = draftToConfigObject(newKeys.draft);
    return [out.auto_discover, 'world_conditions' in out, 'remainders' in out];
  })(),
  [true, true, true],
);
check('新键: 合法配方零问题', validateDraft(newKeys.draft, []), []);

// auto_discover 缺失 ≠ false：缺失时不能导出成 false，否则会覆盖插件的默认值
const noAuto = parseRecipeYaml(
  ['type: vanilla_shaped', 'result: minecraft:stone', 'shape:', '  - "S"', 'ingredients:', '  S: minecraft:cobblestone'].join('\n'),
  'a.yml',
);
if (!noAuto.ok) throw new Error('配方解析失败');
check('新键: 缺失的 auto_discover 保持 null', noAuto.draft.autoDiscover, null);
check('新键: 缺失时不写 auto_discover', 'auto_discover' in draftToConfigObject(noAuto.draft), false);

// 换类型要带上，否则换一次类型就丢配置
const switched = changeDraftType(newKeys.draft, 'vanilla_shapeless');
check('新键: 换类型保留 auto_discover', switched.autoDiscover, true);
check('新键: 换类型保留 remainders', switched.remainders?.length, 2);
// remainders 只对工作台配方生效，换到熔炉要提醒而不是悄悄丢掉
check(
  '新键: 非工作台类型提示 remainders 不生效',
  validateDraft(changeDraftType(newKeys.draft, 'vanilla_smelting_furnace'), [])
    .map((i) => i.key)
    .filter((k) => k === 'issue.remaindersUnsupported'),
  ['issue.remaindersUnsupported'],
);

// 世界条件：写错时插件会让配方在所有世界都不可用，必须拦下
const badWorld = parseRecipeYaml(
  [
    'type: vanilla_shaped',
    'result: minecraft:stone',
    'shape:',
    '  - "S"',
    'ingredients:',
    '  S: minecraft:cobblestone',
    'world_conditions:',
    '  nonsense: x',
    '  difficulty: impossible',
    '  time: abc',
  ].join('\n'),
  'b.yml',
);
if (!badWorld.ok) throw new Error('配方解析失败');
check(
  '新键: 世界条件三类错误都报',
  validateDraft(badWorld.draft, []).map((i) => i.key).filter((k) => k.startsWith('issue.world')),
  ['issue.worldConditionUnknown', 'issue.worldConditionEnum', 'issue.worldConditionRange.type'],
);

// ---------- 营火默认耗时 ----------
/*
 * 旧值 600 与插件两处都对不上：SmeltingRecipeParser 的 DEFAULT_FAST_COOKING_TIME
 * 与创建器菜单的 DEFAULT_TIME 都是 100。
 */
check('默认耗时: 营火 100', createDraft('vanilla_smelting_campfire').cookingTime, 100);
check('默认耗时: 熔炉 200', createDraft('vanilla_smelting_furnace').cookingTime, 200);
check('默认耗时: 烟熏炉 100', createDraft('vanilla_smelting_smoker').cookingTime, 100);
check('默认耗时: 高炉 100', createDraft('vanilla_smelting_blast').cookingTime, 100);

// ---------- 纹饰配方不要求 result ----------
/*
 * SmithingTrimRecipeParser 只读 base / addition / template / trim_pattern，
 * 从不读 result。要求成品会拦住插件完全能加载的配方。
 */
const trim = createDraft('vanilla_smithing_trim');
trim.base = makeItem('minecraft:diamond_sword');
trim.addition = makeItem('minecraft:emerald');
trim.template = makeItem('minecraft:bolt_armor_trim_smithing_template');
trim.trimPattern = 'minecraft:bolt';
check(
  '纹饰: 没有 result 也零问题',
  validateDraft(trim, []).map((i) => i.key).filter((k) => k === 'issue.resultMissing'),
  [],
);
// 其它类型仍然必须有成品
check(
  '非纹饰: 缺 result 仍报错',
  validateDraft(createDraft('vanilla_shaped'), []).map((i) => i.key).includes('issue.resultMissing'),
  true,
);

// ---------- 触发器 enable / enabled ----------
/*
 * 1.16.x 起规范键是 enable，enabled 只是插件为兼容旧配置留的别名。
 * 旧版只认 enabled，于是 enable: false 会被读成 true 并原样写回 —— 静默重新启用。
 */
const tEnable = parseTriggersYaml(['on_a:', '  type: crafting', '  enable: false', '  actions: [tell("x")]'].join('\n'));
if (!tEnable.ok) throw new Error('触发器解析失败');
check('触发器: enable: false 读成停用', tEnable.triggers[0].enabled, false);
check('触发器: 导出写 enable', triggersToYaml(tEnable.triggers).includes('enable: false'), true);
const tLegacy = parseTriggersYaml(['on_b:', '  type: crafting', '  enabled: false', '  actions: [tell("x")]'].join('\n'));
if (!tLegacy.ok) throw new Error('触发器解析失败');
check('触发器: 旧别名 enabled: false 同样读成停用', tLegacy.triggers[0].enabled, false);
const tNone = parseTriggersYaml(['on_c:', '  type: crafting', '  actions: [tell("x")]'].join('\n'));
if (!tNone.ok) throw new Error('触发器解析失败');
check('触发器: 两个键都没有时默认启用', tNone.triggers[0].enabled, true);

// ---------- script 模式条件不再误报 ----------
/*
 * validateTriggers 之前不传 conditionMode，script 模式的 if / return / endif
 * 会被按默认的 and 模式判，整段报成语法错误并拦住导出。
 */
const tScript = parseTriggersYaml(
  [
    'on_d:',
    '  type: crafting',
    '  conditions:',
    '    mode: script',
    '    body:',
    "      - 'if level() >= 10'",
    "      - '  return true'",
    "      - 'endif'",
    '  actions: [tell("x")]',
  ].join('\n'),
);
if (!tScript.ok) throw new Error('触发器解析失败');
check('触发器: script 模式条件零问题', validateTriggers(tScript.triggers), []);
check('触发器: script 模式读成 script', tScript.triggers[0].conditionMode, 'script');
// and 模式下同样的文本仍然是语法错误
const tAnd = parseTriggersYaml(
  ['on_e:', '  type: crafting', '  conditions:', "    - 'if level() >= 10'", '  actions: [tell("x")]'].join('\n'),
);
if (!tAnd.ok) throw new Error('触发器解析失败');
check(
  '触发器: and 模式下的块语法仍被拦',
  validateTriggers(tAnd.triggers).map((i) => i.key).includes('issue.triggerConditionScript'),
  true,
);

// ---------- 物品组引用完整性 ----------
/*
 * 插件支持组内写 tag: 与 item_pack:，旧版把它判成错误（packNested）。
 * 现在按插件的加载规则校验：自引用、引用不存在的组、引用成环都整组加载失败。
 */
const packs = parseItemPacksYaml(
  [
    'a:',
    '  - minecraft:stone',
    '  - tag:planks',
    'b:',
    '  - item_pack:a',
    'c:',
    '  - item_pack:c',
    'd:',
    '  - item_pack:missing',
  ].join('\n'),
);
if (!packs.ok) throw new Error('物品组解析失败');
const packIssues = validateItemPacks(packs.packs);
check(
  '物品组: 含标签与嵌套组的组本身没有报错',
  packIssues.filter((i) => i.key === 'issue.packItemsEmpty' || i.key === 'issue.packNameEmpty'),
  [],
);
check(
  '物品组: 标签与嵌套条目被原样读入',
  packs.packs.map((p) => [p.name, p.items.map((i) => i.kind)]),
  [
    ['a', ['item', 'tag']],
    ['b', ['item_pack']],
    ['c', ['item_pack']],
    ['d', ['item_pack']],
  ],
);
check(
  '物品组: 自引用与缺失引用都报 error',
  packIssues
    .filter((i) => i.key === 'issue.packSelfReference' || i.key === 'issue.packReferenceMissing')
    .map((i) => i.severity + ':' + i.key),
  ['error:issue.packSelfReference', 'error:issue.packReferenceMissing'],
);
// 两条互相引用的组成环
const cyc = parseItemPacksYaml(['x:', '  - item_pack:y', 'y:', '  - item_pack:x'].join('\n'));
if (!cyc.ok) throw new Error('物品组解析失败');
check(
  '物品组: 互相引用判成环',
  validateItemPacks(cyc.packs).map((i) => i.key).includes('issue.packCycle'),
  true,
);
// 合法的嵌套链零问题
const chain = parseItemPacksYaml(['base:', '  - minecraft:stone', 'mid:', '  - item_pack:base', 'top:', '  - item_pack:mid'].join('\n'));
if (!chain.ok) throw new Error('物品组解析失败');
check('物品组: 合法嵌套链零问题', validateItemPacks(chain.packs), []);

// ---------- 配方 ID 推导（与插件 RecipeManager.deriveRecipeName 一致） ----------
/*
 * 插件的推导顺序：反斜杠换成正斜杠 → 减号换成下划线 → 去掉最后一个点之后的部分
 * → 转小写。NamespacedKey(Plugin, key) 随后再转一次小写并校验 [a-z0-9_-./]。
 */
check('配方 ID: 减号换成下划线', deriveRecipeIdFromFileName('my-recipe.yml'), 'my_recipe');
check('配方 ID: 大写转小写', deriveRecipeIdFromFileName('My-Recipe.yml'), 'my_recipe');
check('配方 ID: 去掉扩展名', deriveRecipeIdFromFileName('sword.yml'), 'sword');
check('配方 ID: 多个点只去最后一段', deriveRecipeIdFromFileName('a.b.yml'), 'a.b');
check('配方 ID: 显式 recipe_id 优先', effectiveRecipeId({ fileName: 'a.yml', recipeId: 'custom' }), 'custom');
check('配方 ID: 显式 ID 也转小写', effectiveRecipeId({ fileName: 'a.yml', recipeId: 'Custom_ID' }), 'custom_id');
check('配方 ID: 留空时用文件名', effectiveRecipeId({ fileName: 'My-Sword.yml', recipeId: '' }), 'my_sword');

// 大写与减号不再是问题：插件自己会改写
check('配方 ID: 大写文件名可用', fileNameUsableAsRecipeId('My-Recipe.yml'), true);
check('配方 ID: 减号文件名可用', fileNameUsableAsRecipeId('my-recipe.yml'), true);
check('配方 ID: 斜杠可用（key 允许 /）', fileNameUsableAsRecipeId('pack/sword.yml'), true);
// 真正会让插件加载失败的：空格、中文、其它标点
check('配方 ID: 空格不可用', fileNameUsableAsRecipeId('my recipe.yml'), false);
check('配方 ID: 中文不可用', fileNameUsableAsRecipeId('配方.yml'), false);
check('配方 ID: 空文件名不可用', fileNameUsableAsRecipeId('   '), false);

// 显式 recipe_id：Bukkit 转小写后校验，因此大写合法
const idDraft = createDraft('vanilla_shaped');
idDraft.fileName = 'my recipe';
check('配方 ID: 文件名不可用且没写 ID 时报错', validateDraft(idDraft, []).map((i) => i.key).includes('issue.fileNameNeedsRecipeId'), true);
idDraft.recipeId = 'My_ID';
check(
  '配方 ID: 大写显式 ID 不报错',
  validateDraft(idDraft, []).map((i) => i.key).includes('issue.recipeIdPattern'),
  false,
);
idDraft.recipeId = 'bad id';
check(
  '配方 ID: 含空格的显式 ID 报错',
  validateDraft(idDraft, []).map((i) => i.key).includes('issue.recipeIdPattern'),
  true,
);

// ---------- 未知内容原样保留 ----------
/*
 * 其它插件可以注册自定义的世界条件、剩余物动作与处理器组件。
 * 编辑器不认识它们时必须原样写回，不能因为「没在清单里」就丢掉。
 */
const foreign = parseRecipeYaml(
  [
    'type: vanilla_shaped',
    'result: minecraft:stone',
    'shape:',
    '  - "S"',
    'ingredients:',
    '  S: minecraft:cobblestone',
    'world_conditions:',
    '  myplugin: custom_condition',
    'remainders:',
    '  - ingredient: minecraft:bucket',
    '    action: my_action',
    '    my_arg: 7',
    'result_processors:',
    '  myplugin:custom:',
    '    type: my_behavior',
    '    data:',
    '      anything: [1, 2]',
  ].join('\n'),
  'c.yml',
);
if (!foreign.ok) throw new Error('配方解析失败');
const foreignOut = draftToConfigObject(foreign.draft);
check(
  '保留: 未知世界条件写回',
  (foreignOut.world_conditions as Record<string, unknown>).myplugin,
  'custom_condition',
);
check(
  '保留: 剩余物规则的自定义键写回',
  (foreignOut.remainders as Record<string, unknown>[])[0].my_arg,
  7,
);
check(
  '保留: 未知处理器组件写回',
  JSON.stringify((foreignOut.result_processors as Record<string, unknown>)['myplugin:custom']),
  JSON.stringify({ type: 'my_behavior', data: { anything: [1, 2] } }),
);
/*
 * 三种「未知」的后果并不相同，插件里是三段不同的代码：
 * - 未知世界条件：WorldConditionParser 直接抛 RecipeLoadException，整条配方不加载 → error
 * - 未知剩余物动作：RemainderActionRegistry.create 返回 null，只跳过这一条规则 → warning
 * - 未知处理器组件：ResultProcessorManager 打警告并跳过该键 → warning
 */
check(
  '保留: 未知世界条件是 error（插件会抛异常）',
  validateDraft(foreign.draft, [])
    .filter((i) => i.key === 'issue.worldConditionUnknown')
    .map((i) => i.severity),
  ['error'],
);
check(
  '保留: 未知剩余物动作只是 warning',
  validateDraft(foreign.draft, [])
    .filter((i) => i.key === 'issue.remainderAction')
    .map((i) => i.severity),
  ['warning'],
);
check(
  '保留: 未知处理器组件只是 warning',
  validateDraft(foreign.draft, [])
    .filter((i) => i.key === 'issue.processorUnknownComponent')
    .map((i) => i.severity),
  ['warning'],
);

// ---------- 成品处理器校验 ----------
const rpDraft = createDraft('vanilla_shaped');
rpDraft.result = makeItem('minecraft:diamond_sword');
rpDraft.grid[0] = makeItem('minecraft:diamond');
rpDraft.resultProcessors = {
  lore: { type: 'add', data: { value: ['&7传世'] } },
  display_name: { type: 'add', data: { value: '<player.get("name")> 的剑' } },
};
check('处理器: 合法配置零问题', validateDraft(rpDraft, []).map((i) => i.key).filter((k) => k.startsWith('issue.processor')), []);

// 组件清单与插件源码一致：五个集合组件 + 各版本类里的标量组件
check('处理器: lore 是集合组件', getComponentSpec('lore')?.behaviors.length, 5);
check('处理器: all 只有 copy_from_source', getComponentSpec('all')?.behaviors, ['copy_from_source']);
check('处理器: food 只有 copy / remove', getComponentSpec('food')?.behaviors, ['copy_from_source', 'remove']);
check('处理器: display_name 是 copy / add / remove', getComponentSpec('display_name')?.behaviors, ['copy_from_source', 'add', 'remove']);
check('处理器: item_model 需要 1.21.4+', getComponentSpec('item_model')?.since, '1.21.4+');
check('处理器: 清单外组件返回 undefined', getComponentSpec('myplugin:custom'), undefined);

// 不支持的策略：插件跳过这一个动作
const badBehavior = createDraft('vanilla_shaped');
badBehavior.result = makeItem('minecraft:stone');
badBehavior.grid[0] = makeItem('minecraft:cobblestone');
badBehavior.resultProcessors = { all: { type: 'add' } };
check(
  '处理器: all 不支持 add',
  validateDraft(badBehavior, []).map((i) => i.key).includes('issue.processorBehaviorUnsupported'),
  true,
);
// 缺 type：插件跳过
const noType = createDraft('vanilla_shaped');
noType.result = makeItem('minecraft:stone');
noType.grid[0] = makeItem('minecraft:cobblestone');
noType.resultProcessors = { lore: { type: '' } };
check(
  '处理器: 缺 type 被拦',
  validateDraft(noType, []).map((i) => i.key).includes('issue.processorTypeMissing'),
  true,
);
// 必填字段缺失：display_name 的 add 必须有 value
const noValue = createDraft('vanilla_shaped');
noValue.result = makeItem('minecraft:stone');
noValue.grid[0] = makeItem('minecraft:cobblestone');
noValue.resultProcessors = { display_name: { type: 'add', data: {} } };
check(
  '处理器: 必填 value 缺失被拦',
  validateDraft(noValue, []).map((i) => i.key).includes('issue.processorFieldMissing'),
  true,
);

/*
 * 源物品：工作台与营火配方合成时插件传 null，copy_from_source 会被静默跳过；
 * 熔炉、切石、锻造、酿造、铁砧都传了输入物品。
 */
function needsSourceWarning(type: RecipeTypeId): boolean {
  const d = createDraft(type);
  d.result = makeItem('minecraft:stone');
  d.resultProcessors = { lore: { type: 'copy_from_source' } };
  return validateDraft(d, []).map((i) => i.key).includes('issue.processorNeedsSource');
}
check('处理器: 工作台配方提示没有源物品', needsSourceWarning('vanilla_shaped'), true);
check('处理器: 无序配方提示没有源物品', needsSourceWarning('vanilla_shapeless'), true);
check('处理器: 营火配方提示没有源物品', needsSourceWarning('vanilla_smelting_campfire'), true);
check('处理器: 熔炉配方有源物品', needsSourceWarning('vanilla_smelting_furnace'), false);
check('处理器: 切石配方有源物品', needsSourceWarning('vanilla_stonecutting'), false);
check('处理器: 锻造配方有源物品', needsSourceWarning('vanilla_smithing_transform'), false);
check('处理器: 酿造配方有源物品', needsSourceWarning('vanilla_brewing'), false);
check('处理器: 铁砧配方有源物品', needsSourceWarning('anvil'), false);

// 脚本值：首尾是一对 <> 才算脚本
check('脚本值: <...> 是脚本', isScriptValue('<1 + 1>'), true);
check('脚本值: 内部 > 不影响', isScriptValue('<a > b>'), true);
check('脚本值: 前后空白不影响', isScriptValue('  <1>  '), true);
check('脚本值: 普通文本不是', isScriptValue('hello'), false);
check('脚本值: 数字不是', isScriptValue(5), false);

// ---------- 世界条件范围细查 ----------
function rangeKeys(value: unknown): string[] {
  const d = createDraft('vanilla_shaped');
  d.result = makeItem('minecraft:stone');
  d.grid[0] = makeItem('minecraft:cobblestone');
  d.worldConditions = { time: value as never };
  return validateDraft(d, []).map((i) => i.key).filter((k) => k.startsWith('issue.world'));
}
check('范围: 整数合法', rangeKeys(13000), []);
check('范围: {min,max} 合法', rangeKeys({ min: 13000, max: 23000 }), []);
check('范围: 只写 min 合法', rangeKeys({ min: 13000 }), []);
check('范围: 列表合法', rangeKeys([0, { min: 13000, max: 23000 }]), []);
check('范围: 空列表被拦', rangeKeys([]), ['issue.worldConditionRange.empty']);
check('范围: 多余键被拦', rangeKeys({ min: 1, max: 2, step: 3 }), ['issue.worldConditionRange.key']);
check('范围: 两个键都缺被拦', rangeKeys({}), ['issue.worldConditionRange.bounds']);
check('范围: min 大于 max 被拦', rangeKeys({ min: 5, max: 1 }), ['issue.worldConditionRange.order']);
check('范围: 浮点被拦', rangeKeys(1.5), ['issue.worldConditionRange.type']);
check('范围: 字符串被拦', rangeKeys('abc'), ['issue.worldConditionRange.type']);
// 越界只是永远匹配不上，按 warning 提醒
check(
  '范围: 越界给 warning',
  (() => {
    const d = createDraft('vanilla_shaped');
    d.result = makeItem('minecraft:stone');
    d.grid[0] = makeItem('minecraft:cobblestone');
    d.worldConditions = { moon_phase: 9 };
    return validateDraft(d, []).filter((i) => i.key === 'issue.worldConditionOutOfRange').map((i) => i.severity);
  })(),
  ['warning'],
);

// ---------- 换类型时提示会失效的配置 ----------
/*
 * 三类配置换类型后插件不读：剩余材料、组件保留规则、依赖源物品的处理器动作。
 * 数据不会丢（changeDraftType 原样带过去），但界面上还看得到，所以要提示。
 */
const withRemainders = createDraft('vanilla_shaped');
withRemainders.result = makeItem('minecraft:stone');
withRemainders.remainders = [{ ingredient: 'minecraft:bucket', action: 'keep' }];
check(
  '失效: 工作台 → 熔炉提示剩余材料',
  invalidationsOnTypeChange(withRemainders, 'vanilla_smelting_furnace'),
  ['remainders'],
);
check(
  '失效: 工作台 → 无序仍是工作台，不提示',
  invalidationsOnTypeChange(withRemainders, 'vanilla_shapeless'),
  [],
);
check(
  '失效: 熔炉 → 工作台是开始生效，不提示',
  invalidationsOnTypeChange(
    { ...withRemainders, type: 'vanilla_smelting_furnace' },
    'vanilla_shaped',
  ),
  [],
);
check(
  '失效: 没配剩余材料时不提示',
  invalidationsOnTypeChange(createDraft('vanilla_shaped'), 'vanilla_smelting_furnace'),
  [],
);

const withCopy = createDraft('anvil');
withCopy.result = makeItem('minecraft:stone');
withCopy.copyComponentsRules = ['enchantments'];
check(
  '失效: 铁砧 → 熔炉提示组件保留规则',
  invalidationsOnTypeChange(withCopy, 'vanilla_smelting_furnace'),
  ['copyComponents'],
);
check(
  '失效: 铁砧 → 锻造模板仍读该规则，不提示',
  invalidationsOnTypeChange(withCopy, 'vanilla_smithing_transform'),
  [],
);
check(
  '失效: 工作台带该规则换到铁砧是开始生效，不提示',
  invalidationsOnTypeChange(
    { ...withCopy, type: 'vanilla_shaped' },
    'anvil',
  ),
  [],
);

const withCopySource = createDraft('anvil');
withCopySource.result = makeItem('minecraft:stone');
withCopySource.resultProcessors = { lore: { type: 'copy_from_source' } };
check(
  '失效: 铁砧 → 工作台提示处理器需要源物品',
  invalidationsOnTypeChange(withCopySource, 'vanilla_shaped'),
  ['processorsNeedSource'],
);
check(
  '失效: 铁砧 → 营火同样没有源物品',
  invalidationsOnTypeChange(withCopySource, 'vanilla_smelting_campfire'),
  ['processorsNeedSource'],
);
check(
  '失效: 铁砧 → 熔炉有源物品，不提示',
  invalidationsOnTypeChange(withCopySource, 'vanilla_smelting_furnace'),
  [],
);
const withAdd = createDraft('anvil');
withAdd.result = makeItem('minecraft:stone');
withAdd.resultProcessors = { lore: { type: 'add', data: { value: ['x'] } } };
check(
  '失效: 不依赖源物品的动作不提示',
  invalidationsOnTypeChange(withAdd, 'vanilla_shaped'),
  [],
);
/*
 * 铁砧配方里带剩余材料换到工作台：剩余材料从不生效变成生效，不该提示。
 * 只有「原来读、换过去不读」才算失效。
 */
const anvilWithRemainders = createDraft('anvil');
anvilWithRemainders.result = makeItem('minecraft:stone');
anvilWithRemainders.remainders = [{ ingredient: 'minecraft:bucket', action: 'keep' }];
check(
  '失效: 铁砧带剩余材料换到工作台是开始生效，不提示',
  invalidationsOnTypeChange(anvilWithRemainders, 'vanilla_shaped'),
  [],
);

/*
 * 三类同时命中要在一个真实成立的组合里测。
 * 组件保留规则只在铁砧与锻造上被读，所以「原来读」这一侧只能是铁砧；
 * 而铁砧不读剩余材料，因此三类不可能同时从「读」变成「不读」。
 * 能同时命中的只有两类，其余组合各自单测过。
 */
const twoAtOnce = createDraft('anvil');
twoAtOnce.result = makeItem('minecraft:stone');
twoAtOnce.copyComponentsRules = ['enchantments'];
twoAtOnce.resultProcessors = { lore: { type: 'merge_source' } };
check(
  '失效: 组件规则与源物品动作同时命中',
  invalidationsOnTypeChange(twoAtOnce, 'vanilla_shaped').sort(),
  ['copyComponents', 'processorsNeedSource'],
);
const remaindersAndSource = createDraft('vanilla_shaped');
remaindersAndSource.result = makeItem('minecraft:stone');
remaindersAndSource.remainders = [{ ingredient: 'minecraft:bucket', action: 'keep' }];
remaindersAndSource.resultProcessors = { lore: { type: 'copy_from_source' } };
check(
  '失效: 剩余材料与源物品动作同时命中',
  invalidationsOnTypeChange(remaindersAndSource, 'vanilla_smelting_campfire').sort(),
  ['processorsNeedSource', 'remainders'],
);

// ---------- tag 内容就绪标志 ----------
/*
 * 槽位的标签贴图轮播要按「内容到没到」决定是否重算，不能只数通知次数：
 * ensureTagContentsLoaded 用 started 挡重复加载，通知只发一次，
 * 注册得晚的订阅者收不到，缓存里的空结果就永远不作废。
 */
check('tag 内容未加载时 ready 为 false', tagContentsReady(), false);
check('未加载时解析标签返回空数组', resolveTagItems('planks').length, 0);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
