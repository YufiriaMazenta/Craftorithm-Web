/**
 * 换配方类型时，哪些已配好的东西会在新类型下失效。
 *
 * 换类型不删数据（changeDraftType 会把 remainders、copyComponentsRules、
 * resultProcessors 原样带过去），但插件读不读它们取决于配方类型：
 *
 *   remainders            只有工作台配方（有序 / 无序）会读，其它类型整段忽略
 *   copy_components_rules 只有铁砧与锻造配方会读（插件的 SUPPORT_LEGACY_RECIPE_TYPES）
 *   依赖源物品的处理器动作  工作台与营火配方合成时源物品为 null，动作被静默跳过
 *
 * 这三件事的共同点是「界面上还看得到，插件却不会用」，用户最容易在这里
 * 以为配置生效了。所以换类型时点出来，而不是等导出后才发现。
 */
import { getRecipeType } from '../data/recipeTypes';
import { behaviorNeedsSource } from '../data/resultProcessors';
import type { RecipeDraft, RecipeTypeId } from '../types/recipe';

export type InvalidationKind =
  | 'remainders' // 剩余材料在新类型下被忽略
  | 'copyComponents' // 组件保留规则在新类型下不读
  | 'processorsNeedSource'; // 有处理器动作依赖源物品，而新类型没有

/** 这类配方合成时没有源物品（各监听器传 null）。 */
function hasSourceItem(type: RecipeTypeId): boolean {
  switch (type) {
    case 'vanilla_shaped':
    case 'vanilla_shapeless':
    case 'vanilla_smelting_campfire':
      return false;
    default:
      return true;
  }
}

/** 组件保留规则只在铁砧与锻造配方上被插件读取。 */
function readsCopyComponents(type: RecipeTypeId): boolean {
  return type === 'anvil' || type === 'vanilla_smithing_transform' || type === 'vanilla_smithing_trim';
}

/** 配方里有没有依赖源物品的处理器动作。 */
function hasSourceDependentAction(draft: RecipeDraft): boolean {
  const processors = draft.resultProcessors;
  if (!processors) return false;
  for (const raw of Object.values(processors)) {
    const actions = Array.isArray(raw) ? raw : [raw];
    if (actions.some((action) => behaviorNeedsSource(action.type))) return true;
  }
  return false;
}

/**
 * 从 from 换到 to 时会失效的配置。
 *
 * 只报「新类型下不生效」的那些；反过来（从熔炉换到工作台，剩余材料开始生效）
 * 不算失效，不必提示。
 */
export function invalidationsOnTypeChange(
  draft: RecipeDraft,
  to: RecipeTypeId,
): InvalidationKind[] {
  const from = draft.type;
  const out: InvalidationKind[] = [];

  const toLayout = getRecipeType(to).layout;
  const fromLayout = getRecipeType(from).layout;
  const remaindersReadable = toLayout === 'shaped' || toLayout === 'shapeless';
  const remaindersWereReadable = fromLayout === 'shaped' || fromLayout === 'shapeless';
  if (draft.remainders && draft.remainders.length > 0 && remaindersWereReadable && !remaindersReadable) {
    out.push('remainders');
  }

  if (draft.copyComponentsRules.length > 0 && readsCopyComponents(from) && !readsCopyComponents(to)) {
    out.push('copyComponents');
  }

  /*
   * 处理器动作这一条不看「原来有没有源物品」：工作台配方里配了 copy_from_source
   * 时它本来就不生效，用户是在界面上看到它、以为它有效的。换到同样没有源物品
   * 的类型（或从有源物品的类型换过来）都该点出来，否则这条动作会一直悄悄空转。
   */
  if (!hasSourceItem(to) && hasSourceDependentAction(draft)) {
    out.push('processorsNeedSource');
  }

  return out;
}
