import { Field } from './primitives/Field';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n';
import type { RecipeDraft, WorldConditionValue, WorldConditions } from '../types/recipe';

/**
 * 世界条件（world_conditions）编辑器。
 *
 * 六个内置条件来自插件 WorldConditionRegistry；其它插件可以再注册条件，
 * 那些键不在这里编辑，但会原样保留在草稿里（见 recipeKeys 的归一化）。
 *
 * 多种条件之间是「与」关系：全部满足时配方才可用。条件写错时插件在加载期
 * 直接抛 RecipeLoadException，配方在所有世界都不可用，因此这里的每一步都
 * 尽量只产出插件一定接受的写法。
 *
 * 呈现上只列出已经启用的条件：没启用的六个空卡片会把这一段撑得很长，
 * 而它们本来就什么都不做。
 */

/** 单值条件的枚举值（插件各自 switch 里的分支，大小写不敏感）。 */
const ENUMS: Record<string, readonly string[]> = {
  difficulty: ['peaceful', 'easy', 'normal', 'hard'],
  weather: ['clear', 'rain', 'thunder'],
  environment: ['normal', 'nether', 'the_end', 'custom'],
};

const RANGES: Record<string, { min: number; max: number }> = {
  time: { min: 0, max: 23999 },
  moon_phase: { min: 0, max: 7 },
};

const KNOWN_KEYS = ['name', 'time', 'difficulty', 'weather', 'environment', 'moon_phase'] as const;

function isRangeNode(value: unknown): value is { min?: number | null; max?: number | null } {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asList(value: WorldConditionValue | undefined): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? [...value] : [value];
}

/** 文本类条件的当前值：一律按列表编辑，单值在导出时压回标量。 */
function textListOf(value: WorldConditionValue | undefined): string[] {
  return asList(value).map((item) => (typeof item === 'string' ? item : String(item)));
}

/** 数值类条件的当前值：每个元素要么是整数，要么是 { min, max }。 */
function rangeListOf(
  value: WorldConditionValue | undefined,
): Array<number | { min?: number | null; max?: number | null }> {
  return asList(value).map((item) =>
    typeof item === 'number' || isRangeNode(item) ? (item as number) : Number.NaN,
  );
}

/** 列表只有一个元素时写回标量，与手写 YAML 的常见写法一致。 */
function pack<T>(list: T[]): WorldConditionValue {
  return (list.length === 1 ? list[0] : list) as WorldConditionValue;
}

/** 新启用一个条件时的初值：插件一定接受的最小写法。 */
function initialValue(key: string): WorldConditionValue {
  if (key in RANGES) return [RANGES[key].min];
  const options = ENUMS[key];
  return options ? [options[0]] : [''];
}

export function WorldConditionsEditor({
  draft,
  onChange,
}: {
  draft: RecipeDraft;
  onChange: (draft: RecipeDraft) => void;
}) {
  const { t } = useI18n();
  const section: WorldConditions = draft.worldConditions ?? {};

  function setKey(key: string, value: WorldConditionValue | null) {
    const next: WorldConditions = { ...section };
    if (value === null) delete next[key];
    else next[key] = value;
    onChange({
      ...draft,
      worldConditions: Object.keys(next).length > 0 ? next : null,
    });
  }

  // 按内置条件的固定顺序排，未知键（其它插件注册的）排在最后
  const enabled = Object.keys(section).sort((a, b) => {
    const ia = KNOWN_KEYS.indexOf(a as never);
    const ib = KNOWN_KEYS.indexOf(b as never);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const available = KNOWN_KEYS.filter((key) => !(key in section));

  return (
    <div className="wc-editor">
      <p className="field-hint">{t('worldConditions.hint')}</p>

      {enabled.map((key) => {
        const isRange = key in RANGES;
        const options = ENUMS[key];
        return (
          <div key={key} className="wc-row">
            <div className="wc-row-head">
              <span className="wc-row-name">{t(`worldConditions.key.${key}` as MessageKey)}</span>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-label={t('worldConditions.remove', { name: t(`worldConditions.key.${key}` as MessageKey) })}
                onClick={() => setKey(key, null)}
              >
                ×
              </button>
            </div>

            {isRange ? (
              <RangeListEditor
                keyName={key}
                items={rangeListOf(section[key])}
                range={RANGES[key]}
                onChange={(items) => setKey(key, pack(items))}
              />
            ) : null}

            {options ? (
              <div className="chip-row">
                {options.map((option) => {
                  const selected = textListOf(section[key]).includes(option);
                  return (
                    <button
                      key={option}
                      type="button"
                      className="chip"
                      aria-pressed={selected}
                      onClick={() => {
                        const current = textListOf(section[key]);
                        const next = selected
                          ? current.filter((item) => item !== option)
                          : [...current, option];
                        setKey(key, next.length > 0 ? pack(next) : null);
                      }}
                    >
                      {t(`worldConditions.value.${key}.${option}` as MessageKey)}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {!isRange && !options ? (
              <WorldNameList
                names={textListOf(section[key])}
                onChange={(names) => setKey(key, names.length > 0 ? pack(names) : null)}
              />
            ) : null}
          </div>
        );
      })}

      {available.length > 0 ? (
        <Field label={t('worldConditions.add')} htmlFor="wc-add">
          <select
            id="wc-add"
            className="select"
            value=""
            onChange={(event) => {
              const key = event.target.value;
              if (key) setKey(key, initialValue(key));
              event.target.value = '';
            }}
          >
            <option value="">{t('fields.unspecified')}</option>
            {available.map((key) => (
              <option key={key} value={key}>
                {t(`worldConditions.key.${key}` as MessageKey)}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
    </div>
  );
}

/** 世界名：每行一个，插件按名字精确匹配。 */
function WorldNameList({
  names,
  onChange,
}: {
  names: string[];
  onChange: (names: string[]) => void;
}) {
  const { t } = useI18n();
  return (
    <Field label={t('worldConditions.names')} htmlFor="wc-world-names">
      <textarea
        id="wc-world-names"
        className="input input-mono textarea"
        rows={Math.min(6, Math.max(2, names.length + 1))}
        placeholder={'world\nworld_nether'}
        value={names.join('\n')}
        onChange={(event) =>
          onChange(
            event.target.value
              .split('\n')
              .map((line) => line.trim())
              .filter((line, index, all) => line !== '' || index === all.length - 1),
          )
        }
      />
    </Field>
  );
}

/**
 * 整数范围列表：每个元素是「等于某值」或「min ~ max 区间」。
 *
 * 插件 IntRanges 允许只写一边（单边限制）。这里只在界面上给出范围提示，
 * 不替用户夹取值 —— 越界值插件照常加载，只是永远匹配不上，校验层会提示。
 */
function RangeListEditor({
  keyName,
  items,
  range,
  onChange,
}: {
  keyName: string;
  items: Array<number | { min?: number | null; max?: number | null }>;
  range: { min: number; max: number };
  onChange: (items: Array<number | { min?: number | null; max?: number | null }>) => void;
}) {
  const { t } = useI18n();

  function patch(index: number, next: number | { min?: number | null; max?: number | null }) {
    const list = [...items];
    list[index] = next;
    onChange(list);
  }

  return (
    <div className="wc-ranges">
      {items.map((item, index) => {
        const isRange = isRangeNode(item);
        return (
          <div key={index} className="wc-range">
            {/*
              「等于 / 区间」放在每一行的最左侧时，它和右边的输入框读起来是
              一个整体却又各占一格，窄屏下还会把输入框挤到第二行。
              改成行内的模式开关：标签与输入框同一基线左右排列。
            */}
            <button
              type="button"
              className="chip wc-mode"
              aria-pressed={isRange}
              aria-label={isRange ? t('worldConditions.range') : t('worldConditions.exact')}
              onClick={() =>
                patch(index, isRange ? range.min : { min: range.min, max: range.max })
              }
            >
              {isRange ? t('worldConditions.range') : t('worldConditions.exact')}
            </button>

            {isRange ? (
              <>
                <label className="wc-inline" htmlFor={`wc-${keyName}-${index}-min`}>
                  <span className="wc-inline-label">{t('worldConditions.min')}</span>
                  <input
                    id={`wc-${keyName}-${index}-min`}
                    className="input wc-inline-input"
                    type="number"
                    min={range.min}
                    max={range.max}
                    value={item.min ?? 0}
                    onChange={(event) => {
                      const parsed = Number.parseInt(event.target.value, 10);
                      patch(index, { ...item, min: Number.isNaN(parsed) ? 0 : parsed });
                    }}
                  />
                </label>
                <label className="wc-inline" htmlFor={`wc-${keyName}-${index}-max`}>
                  <span className="wc-inline-label">{t('worldConditions.max')}</span>
                  <input
                    id={`wc-${keyName}-${index}-max`}
                    className="input wc-inline-input"
                    type="number"
                    min={range.min}
                    max={range.max}
                    value={item.max ?? 0}
                    onChange={(event) => {
                      const parsed = Number.parseInt(event.target.value, 10);
                      patch(index, { ...item, max: Number.isNaN(parsed) ? 0 : parsed });
                    }}
                  />
                </label>
              </>
            ) : (
              <label className="wc-inline" htmlFor={`wc-${keyName}-${index}-value`}>
                <span className="wc-inline-label">{t('worldConditions.value')}</span>
                <input
                  id={`wc-${keyName}-${index}-value`}
                  className="input wc-inline-input"
                  type="number"
                  min={range.min}
                  max={range.max}
                  value={typeof item === 'number' ? item : range.min}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    patch(index, Number.isNaN(parsed) ? range.min : parsed);
                  }}
                />
              </label>
            )}

            <button
              type="button"
              className="wc-remove"
              aria-label={t('worldConditions.removeRange', { index: index + 1 })}
              onClick={() => onChange(items.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="btn btn-sm wc-add-range"
        onClick={() => onChange([...items, range.min])}
      >
        {t('worldConditions.addRange')}
      </button>
    </div>
  );
}

/**
 * 自动解锁配方书（auto_discover）三态选择。
 *
 * 「跟随默认」必须是一个独立的选项：插件读不到这个键时用 config.yml 的
 * recipe.default_auto_discover，写成 false 会覆盖服务器管理员的设置。
 */
export function AutoDiscoverEditor({
  draft,
  onChange,
}: {
  draft: RecipeDraft;
  onChange: (draft: RecipeDraft) => void;
}) {
  const { t } = useI18n();
  const options: Array<{ value: 'default' | 'true' | 'false'; label: string }> = [
    { value: 'default', label: t('autoDiscover.default') },
    { value: 'true', label: t('autoDiscover.on') },
    { value: 'false', label: t('autoDiscover.off') },
  ];
  const current =
    draft.autoDiscover === null ? 'default' : draft.autoDiscover ? 'true' : 'false';

  return (
    <div className="wc-editor">
      <p className="field-hint">{t('autoDiscover.hint')}</p>
      <div className="chip-row" role="group" aria-label={t('autoDiscover.section')}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="chip"
            aria-pressed={current === option.value}
            onClick={() =>
              onChange({
                ...draft,
                autoDiscover:
                  option.value === 'default' ? null : option.value === 'true',
              })
            }
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
