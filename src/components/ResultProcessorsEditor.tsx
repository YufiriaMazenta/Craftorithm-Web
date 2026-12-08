import { Field } from './primitives/Field';
import { NumberField } from './primitives/NumberField';
import {
  ATTRIBUTE_OPERATIONS,
  ATTRIBUTE_SLOTS,
  RESULT_PROCESSOR_COMPONENTS,
  behaviorNeedsSource,
  behaviorReadsData,
  getComponentSpec,
  isScriptValue,
  type FieldSpec,
} from '../data/resultProcessors';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n';
import type {
  RecipeDraft,
  ResultProcessorAction,
  ResultProcessors,
} from '../types/recipe';

/**
 * 成品处理器（result_processors）编辑器。
 *
 * 结构与插件一致：组件名 → 一个动作或动作列表，动作是 { type, data }。
 * 组件内动作按书写顺序执行，组件之间按 YAML 里的键顺序执行，所以界面上
 * 只允许「追加」与「删除」，不提供排序 —— 重排会改变结果。
 *
 * 清单外的组件（其它插件注册的）原样保留，只允许删除：编辑器不认识它的
 * data 形状，任何改写都可能破坏它。
 */

/** 这类配方合成时没有源物品（插件各监听器传 null）。 */
function hasSourceItem(type: RecipeDraft['type']): boolean {
  switch (type) {
    case 'vanilla_shaped':
    case 'vanilla_shapeless':
    case 'vanilla_smelting_campfire':
      return false;
    default:
      return true;
  }
}

function actionsOf(value: ResultProcessorAction | ResultProcessorAction[]): ResultProcessorAction[] {
  return Array.isArray(value) ? value : [value];
}

/**
 * 新建动作时默认选哪个行为。
 *
 * 组件清单里 behaviors 的第一项是 copy_from_source，但工作台配方没有源物品，
 * 一加进来就会弹「不会生效」。有源物品时才默认复制，否则选第一个不依赖源物品
 * 且会写配置值的行为（add / set），让新建的动作一上来就是有效的。
 */
function defaultBehavior(spec: ReturnType<typeof getComponentSpec>, hasSource: boolean): string {
  const behaviors = spec?.behaviors ?? ['copy_from_source'];
  if (hasSource || !spec) return behaviors[0];
  const writable = behaviors.find((b) => b === 'add' || b === 'set');
  return writable ?? behaviors.find((b) => !behaviorNeedsSource(b)) ?? behaviors[0];
}

/** 组件名与动作在界面上的说明文案（缺翻译时回落到标识符本身）。 */
function labelOf(t: (key: MessageKey) => string, group: string, name: string): string {
  const text = t(`${group}.${name}` as MessageKey);
  return text === `${group}.${name}` ? name : text;
}

export function ResultProcessorsEditor({
  draft,
  onChange,
}: {
  draft: RecipeDraft;
  onChange: (draft: RecipeDraft) => void;
}) {
  const { t } = useI18n();
  const processors: ResultProcessors = draft.resultProcessors ?? {};
  const names = Object.keys(processors);
  const sourceAvailable = hasSourceItem(draft.type);
  const legacyActive =
    draft.copyComponentsRules.length > 0 && Object.keys(processors).length > 0;

  function write(next: ResultProcessors) {
    onChange({ ...draft, resultProcessors: Object.keys(next).length > 0 ? next : null });
  }

  function setComponent(name: string, actions: ResultProcessorAction[]) {
    const next = { ...processors };
    if (actions.length === 0) delete next[name];
    // 单个动作压成映射，与手写 YAML 的常用写法一致
    else next[name] = actions.length === 1 ? actions[0] : actions;
    write(next);
  }

  function addComponent(name: string) {
    if (!name || name in processors) return;
    write({ ...processors, [name]: { type: defaultBehavior(getComponentSpec(name), sourceAvailable) } });
  }

  const available = RESULT_PROCESSOR_COMPONENTS.filter((spec) => !(spec.name in processors));

  return (
    <div className="rp-editor">
      <p className="field-hint">{t('processors.hint')}</p>
      {legacyActive ? <p className="notice">{t('processors.legacyNotice')}</p> : null}

      {names.map((name) => {
        const spec = getComponentSpec(name);
        const actions = actionsOf(processors[name]);
        return (
          <div key={name} className="rp-card">
            <div className="rp-card-head">
              <span className="rp-name">{name}</span>
              {spec ? (
                <span className="rp-doc">{labelOf(t, 'processor', name)}</span>
              ) : null}
              {spec?.since ? (
                <span className="rp-badge">{t('processors.since', { since: spec.since })}</span>
              ) : null}
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-label={t('processors.removeComponent', { name })}
                onClick={() => {
                  const next = { ...processors };
                  delete next[name];
                  write(next);
                }}
              >
                ×
              </button>
            </div>

            {spec ? null : (
              <p className="field-hint">{t('processors.unknownComponent')}</p>
            )}

            {actions.map((action, index) => (
              <ActionEditor
                key={index}
                componentName={name}
                action={action}
                index={index}
                sourceAvailable={sourceAvailable}
                onChange={(next) => {
                  const list = [...actions];
                  list[index] = next;
                  setComponent(name, list);
                }}
                onRemove={() => setComponent(name, actions.filter((_, i) => i !== index))}
              />
            ))}

            {spec && spec.behaviors.length > 1 ? (
              <button
                type="button"
                className="btn btn-sm rp-add-action"
                onClick={() =>
                  setComponent(name, [...actions, { type: defaultBehavior(spec, sourceAvailable) }])
                }
              >
                {t('processors.addAction')}
              </button>
            ) : null}
          </div>
        );
      })}

      {available.length > 0 ? (
        <Field label={t('processors.addComponent')} htmlFor="rp-add">
          <select
            id="rp-add"
            className="select"
            value=""
            onChange={(event) => {
              addComponent(event.target.value);
              event.target.value = '';
            }}
          >
            <option value="">{t('fields.unspecified')}</option>
            {available.map((spec) => (
              <option key={spec.name} value={spec.name}>
                {labelOf(t, 'processor', spec.name)}
                {spec.since ? ' · ' + t('processors.since', { since: spec.since }) : ''}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
    </div>
  );
}

function ActionEditor({
  componentName,
  action,
  index,
  sourceAvailable,
  onChange,
  onRemove,
}: {
  componentName: string;
  action: ResultProcessorAction;
  index: number;
  sourceAvailable: boolean;
  onChange: (action: ResultProcessorAction) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const spec = getComponentSpec(componentName);
  const behaviors = spec?.behaviors ?? [];
  const needsSource = behaviorNeedsSource(action.type);
  const readsData = spec ? behaviorReadsData(action.type) : false;
  const typeId = 'rp-' + componentName + '-' + index + '-type';

  return (
    <div className="rp-action">
      <div className="rp-action-head">
        <Field label={t('processors.behavior')} htmlFor={typeId}>
          <select
            id={typeId}
            className="select"
            value={action.type}
            onChange={(event) => {
              /*
               * 换行为时清掉 data：不同行为读的字段不同，留着旧 data
               * 会写出插件不读的键，界面上也看不出它还有效。
               */
              onChange({ type: event.target.value });
            }}
          >
            {behaviors.map((behavior) => (
              <option key={behavior} value={behavior}>
                {behavior} · {labelOf(t, 'processor.behavior', behavior)}
              </option>
            ))}
          </select>
        </Field>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          aria-label={t('processors.removeAction', { name: componentName, index: index + 1 })}
          onClick={onRemove}
        >
          ×
        </button>
      </div>

      {needsSource && !sourceAvailable ? (
        <p className="notice">{t('processors.noSource')}</p>
      ) : null}

      {readsData && spec
        ? spec.fields.map((field) => (
            <DataField
              key={field.key}
              componentName={componentName}
              action={action}
              field={field}
              index={index}
              onChange={onChange}
            />
          ))
        : null}
    </div>
  );
}

/** data 里的一个字段。形状随组件而定，脚本值一律按文本编辑。 */
function DataField({
  componentName,
  action,
  field,
  index,
  onChange,
}: {
  componentName: string;
  action: ResultProcessorAction;
  field: FieldSpec;
  index: number;
  onChange: (action: ResultProcessorAction) => void;
}) {
  const { t } = useI18n();
  const data = action.data ?? {};
  const raw = data[field.key];
  const id = 'rp-' + componentName + '-' + index + '-' + field.key;

  function write(value: unknown) {
    const next = { ...data };
    if (value === undefined) delete next[field.key];
    else next[field.key] = value;
    onChange({ ...action, data: Object.keys(next).length > 0 ? next : undefined });
  }

  switch (field.kind) {
    case 'bool':
      return (
        <Field label={t('processors.dataBool')} htmlFor={id}>
          <select
            id={id}
            className="select"
            value={raw === true ? 'true' : raw === false ? 'false' : ''}
            onChange={(event) =>
              write(event.target.value === '' ? undefined : event.target.value === 'true')
            }
          >
            <option value="">{t('fields.unspecified')}</option>
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        </Field>
      );
    case 'enum':
      return (
        <Field label={t('processors.dataEnum')} htmlFor={id}>
          <select
            id={id}
            className="select"
            value={typeof raw === 'string' ? raw : ''}
            onChange={(event) => write(event.target.value || undefined)}
          >
            <option value="">{t('fields.unspecified')}</option>
            {(field.options ?? []).map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </Field>
      );
    case 'int':
    case 'decimal':
      return (
        <ScriptableValueField
          id={id}
          label={t(field.kind === 'int' ? 'processors.dataInt' : 'processors.dataDecimal')}
          raw={raw}
          numeric
          onChange={write}
        />
      );
    case 'text':
    case 'key':
      return (
        <ScriptableValueField
          id={id}
          label={t(field.kind === 'key' ? 'processors.dataKey' : 'processors.dataText')}
          raw={raw}
          onChange={write}
        />
      );
    case 'textList':
      return <LinesField id={id} label={t('processors.dataLines')} raw={raw} onChange={write} />;
    case 'enchantList':
      return (
        <KeyValueLinesField
          id={id}
          label={t('processors.dataEnchantments')}
          raw={raw}
          numericValue
          onChange={write}
        />
      );
    case 'pdcEntries':
      return (
        <KeyValueLinesField
          id={id}
          label={t('processors.dataPdc')}
          raw={raw}
          onChange={write}
        />
      );
    case 'attributeList':
      return <AttributeListField id={id} raw={raw} onChange={write} />;
    default:
      return null;
  }
}

/**
 * 单个值：字面量或 <脚本>。
 *
 * 插件 ValueProviders 只看「首尾是不是一对 <>」，所以数字与布尔也能写成脚本；
 * 界面上统一用文本框，输进去以 < 开头就按脚本保留，否则按字面量解析。
 */
function ScriptableValueField({
  id,
  label,
  raw,
  numeric,
  onChange,
}: {
  id: string;
  label: string;
  raw: unknown;
  numeric?: boolean;
  onChange: (value: unknown) => void;
}) {
  const { t } = useI18n();
  const text = raw === undefined || raw === null ? '' : String(raw);
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={isScriptValue(raw) ? t('processors.scriptHint') : undefined}
    >
      <input
        id={id}
        className="input input-mono"
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          if (next === '') {
            onChange(undefined);
            return;
          }
          if (isScriptValue(next) || !numeric) {
            onChange(next);
            return;
          }
          const parsed = Number(next);
          onChange(Number.isFinite(parsed) ? parsed : next);
        }}
      />
    </Field>
  );
}

/** 字符串列表：每行一条。 */
function LinesField({
  id,
  label,
  raw,
  onChange,
}: {
  id: string;
  label: string;
  raw: unknown;
  onChange: (value: unknown) => void;
}) {
  const lines = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
  return (
    <Field label={label} htmlFor={id}>
      <textarea
        id={id}
        className="input input-mono textarea"
        rows={Math.min(8, Math.max(2, lines.length + 1))}
        value={lines.join('\n')}
        onChange={(event) => {
          const next = event.target.value.split('\n');
          // 末尾空行是输入过程中的自然状态，不当作「清空」
          const kept = next.filter((line, i) => line !== '' || i === next.length - 1);
          onChange(kept.length === 1 && kept[0] === '' ? undefined : kept);
        }}
      />
    </Field>
  );
}

/**
 * 「键 → 值」映射，编辑成每行「键 值」。
 *
 * 附魔与 PDC 在 add / set 时都把 data 的顶层键当作数据本身（附魔 ID / PDC 键），
 * 而不是读 data.value，所以这里直接编辑映射；数值键按 number 写回，
 * 其余按字符串，脚本值原样保留。
 */
function KeyValueLinesField({
  id,
  label,
  raw,
  numericValue,
  onChange,
}: {
  id: string;
  label: string;
  raw: unknown;
  numericValue?: boolean;
  onChange: (value: unknown) => void;
}) {
  const { t } = useI18n();
  const entries =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.entries(raw as Record<string, unknown>)
      : [];
  const text = entries.map(([key, value]) => key + ' ' + String(value)).join('\n');

  return (
    <Field label={label} htmlFor={id} hint={t('processors.scriptHint')}>
      <textarea
        id={id}
        className="input input-mono textarea"
        rows={Math.min(8, Math.max(2, entries.length + 1))}
        value={text}
        placeholder={numericValue ? 'minecraft:sharpness 5' : 'myplugin:tier 3'}
        onChange={(event) => {
          const next: Record<string, unknown> = {};
          for (const line of event.target.value.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const space = trimmed.indexOf(' ');
            if (space === -1) {
              next[trimmed] = '';
              continue;
            }
            const key = trimmed.slice(0, space);
            const valueText = trimmed.slice(space + 1).trim();
            if (isScriptValue(valueText)) {
              next[key] = valueText;
              continue;
            }
            if (numericValue) {
              const parsed = Number(valueText);
              next[key] = Number.isFinite(parsed) && valueText !== '' ? parsed : valueText;
              continue;
            }
            next[key] = valueText;
          }
          onChange(Object.keys(next).length > 0 ? next : undefined);
        }}
      />
    </Field>
  );
}

/** 属性修饰器列表：每条 { attribute, operation, amount, slot }。 */
function AttributeListField({
  id,
  raw,
  onChange,
}: {
  id: string;
  raw: unknown;
  onChange: (value: unknown) => void;
}) {
  const { t } = useI18n();
  const entries: Record<string, unknown>[] = Array.isArray(raw)
    ? raw.filter(
        (item): item is Record<string, unknown> =>
          !!item && typeof item === 'object' && !Array.isArray(item),
      )
    : [];

  function patch(index: number, changes: Record<string, unknown>) {
    const next = [...entries];
    next[index] = { ...next[index], ...changes };
    onChange(next);
  }

  return (
    <fieldset className="rp-attributes">
      <legend className="field-label">{t('processors.dataAttributes')}</legend>
      {entries.map((entry, index) => (
        <div key={index} className="rp-attribute">
          <Field label={t('processors.attribute')} htmlFor={id + '-' + index + '-attr'}>
            <input
              id={id + '-' + index + '-attr'}
              className="input input-mono"
              placeholder="minecraft:generic_attack_damage"
              value={typeof entry.attribute === 'string' ? entry.attribute : ''}
              onChange={(event) => patch(index, { attribute: event.target.value })}
            />
          </Field>
          <Field label={t('processors.operation')} htmlFor={id + '-' + index + '-op'}>
            <select
              id={id + '-' + index + '-op'}
              className="select"
              value={typeof entry.operation === 'string' ? entry.operation : ''}
              onChange={(event) => patch(index, { operation: event.target.value || undefined })}
            >
              <option value="">{t('fields.unspecified')}</option>
              {ATTRIBUTE_OPERATIONS.map((operation) => (
                <option key={operation} value={operation}>
                  {operation}
                </option>
              ))}
            </select>
          </Field>
          <NumberField
            id={id + '-' + index + '-amount'}
            label={t('processors.amount')}
            step={0.1}
            value={typeof entry.amount === 'number' ? entry.amount : 0}
            onChange={(amount) => patch(index, { amount })}
          />
          <Field label={t('processors.slot')} htmlFor={id + '-' + index + '-slot'}>
            <select
              id={id + '-' + index + '-slot'}
              className="select"
              value={typeof entry.slot === 'string' ? entry.slot : ''}
              onChange={(event) => patch(index, { slot: event.target.value || undefined })}
            >
              <option value="">{t('fields.unspecified')}</option>
              {ATTRIBUTE_SLOTS.map((slot) => (
                <option key={slot} value={slot}>
                  {slot}
                </option>
              ))}
            </select>
          </Field>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-label={t('processors.removeEntry', { index: index + 1 })}
            onClick={() => onChange(entries.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-sm"
        onClick={() =>
          onChange([...entries, { attribute: '', operation: 'add_number', amount: 0 }])
        }
      >
        {t('processors.addEntry')}
      </button>
    </fieldset>
  );
}
