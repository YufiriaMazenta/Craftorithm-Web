import { getRecipeType } from '../data/recipeTypes';
import { NumberField } from './primitives/NumberField';
import { Field } from './primitives/Field';
import { ItemSlot } from './ItemSlot';
import { parseChoice, choiceToString } from '../lib/choice';
import { originOf, type PickerOrigin } from '../lib/pickerOrigin';
import { usePackItems } from '../lib/usePackItems';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n';
import type { ItemPack, RecipeDraft, RemainderRule, SlotValue } from '../types/recipe';

/** 剩余物条目在草稿里的位置。ingredientIndex 为 -1 表示新建。 */
export type RemainderSlot = {
  ruleIndex: number;
  field: 'ingredient' | 'item';
};

/** 插件内置的三个动作（RemainderActionRegistry）。 */
const ACTIONS = ['damage', 'replace', 'keep'] as const;

/**
 * 合成剩余材料（remainders）编辑器。
 *
 * 只对工作台配方生效：其余类型导出的键会被插件整段忽略，所以这里直接说明，
 * 而不是把规则藏起来 —— 用户切到别的类型时仍然看得到自己配过什么。
 *
 * ingredient 与 item 都用物品选择器：前者可以是物品 / 标签 / 物品组，
 * 后者只能是具体物品（插件用 matchItem 取唯一物品）。
 */
export function RemaindersEditor({
  draft,
  itemPacks,
  onChange,
  onOpenSlot,
}: {
  draft: RecipeDraft;
  itemPacks: ItemPack[];
  onChange: (draft: RecipeDraft) => void;
  onOpenSlot: (slot: RemainderSlot, label: string, origin: PickerOrigin | null) => void;
}) {
  const { t } = useI18n();
  const packItems = usePackItems(itemPacks);
  const layout = getRecipeType(draft.type).layout;
  const supported = layout === 'shaped' || layout === 'shapeless';
  const rules = draft.remainders ?? [];

  function update(next: RemainderRule[]) {
    onChange({ ...draft, remainders: next.length > 0 ? next : null });
  }

  function patch(index: number, changes: Partial<RemainderRule>) {
    const next = [...rules];
    next[index] = { ...next[index], ...changes };
    update(next);
  }

  return (
    <div className='rm-editor'>
      <p className='field-hint'>{t('remainders.hint')}</p>
      {supported ? null : (
        <p className='notice'>{t('remainders.unsupported')}</p>
      )}

      {rules.map((rule, index) => (
        <div key={index} className='rm-rule'>
          {/*
            槽位自己会显示「材料」二字（空槽位时），再放一个同名标签就是同一句说两遍。
            头部只留序号与删除。
          */}
          <div className='rm-rule-head'>
            <span className='rm-rule-index'>{index + 1}</span>
            <button
              type='button'
              className='btn btn-sm btn-quiet'
              aria-label={t('remainders.remove', { index: index + 1 })}
              onClick={() => update(rules.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>

          <div className='rm-rule-body'>
            <ItemSlot
              value={parseChoice(rule.ingredient)}
              label={t('remainders.ingredient')}
              packItems={
                parseChoice(rule.ingredient)?.kind === 'item_pack'
                  ? packItems(parseChoice(rule.ingredient)?.id ?? '')
                  : undefined
              }
              onClick={(event) =>
                onOpenSlot(
                  { ruleIndex: index, field: 'ingredient' },
                  t('remainders.ingredient'),
                  originOf(event.currentTarget),
                )
              }
            />

            <Field label={t('remainders.action')} htmlFor={`rm-action-${index}`}>
              <select
                id={`rm-action-${index}`}
                className='select'
                value={ACTIONS.includes(rule.action.toLowerCase() as never) ? rule.action.toLowerCase() : ''}
                onChange={(event) => {
                  const action = event.target.value;
                  const next: RemainderRule = { ...rule, action };
                  // 换动作时清掉上一个动作的专属字段，否则会写出插件不读的键
                  if (action !== 'damage') delete next.damage;
                  if (action !== 'replace') delete next.item;
                  if (action === 'damage' && next.damage === undefined) next.damage = 1;
                  const list = [...rules];
                  list[index] = next;
                  update(list);
                }}
              >
                <option value=''>{t('fields.unspecified')}</option>
                {ACTIONS.map((action) => (
                  <option key={action} value={action}>
                    {t(`remainders.action.${action}` as MessageKey)}
                  </option>
                ))}
              </select>
            </Field>

            {rule.action.toLowerCase() === 'damage' ? (
              <NumberField
                id={`rm-damage-${index}`}
                label={t('remainders.damage')}
                min={1}
                value={typeof rule.damage === 'number' ? rule.damage : 0}
                onChange={(damage) => patch(index, { damage })}
              />
            ) : null}

            {rule.action.toLowerCase() === 'replace' ? (
              <div className='rm-replace'>
                <ItemSlot
                  value={parseChoice(rule.item)}
                  label={t('remainders.item')}
                  onClick={(event) =>
                    onOpenSlot(
                      { ruleIndex: index, field: 'item' },
                      t('remainders.item'),
                      originOf(event.currentTarget),
                    )
                  }
                />
                <span className='field-hint'>{t('remainders.itemHint')}</span>
              </div>
            ) : null}
          </div>
          <p className='field-hint rm-rule-hint'>{t('remainders.ingredientHint')}</p>
        </div>
      ))}

      <button
        type='button'
        className='btn btn-sm rm-add'
        onClick={() => update([...rules, { ingredient: '', action: 'keep' }])}
      >
        {t('remainders.add')}
      </button>
    </div>
  );
}

/** 把选择器选中的材料写回一条剩余物规则。 */
export function writeRemainderSlot(
  rules: RemainderRule[] | null,
  slot: RemainderSlot,
  value: SlotValue,
): RemainderRule[] | null {
  const list = [...(rules ?? [])];
  const rule = list[slot.ruleIndex];
  if (!rule) return rules;
  // 选择器里清空等于删除这个槽位；ingredient 是必填，删掉就等于删整条规则
  if (!value) {
    if (slot.field === 'ingredient') {
      const next = list.filter((_, i) => i !== slot.ruleIndex);
      return next.length > 0 ? next : null;
    }
    const cleared = { ...rule };
    delete cleared.item;
    list[slot.ruleIndex] = cleared;
    return list;
  }
  const text = choiceToString(value);
  list[slot.ruleIndex] = slot.field === 'ingredient' ? { ...rule, ingredient: text } : { ...rule, item: text };
  return list;
}

/** 选择器当前该显示的值。 */
export function readRemainderSlot(rules: RemainderRule[] | null, slot: RemainderSlot): SlotValue {
  const rule = rules?.[slot.ruleIndex];
  if (!rule) return null;
  return parseChoice(slot.field === 'ingredient' ? rule.ingredient : rule.item);
}
