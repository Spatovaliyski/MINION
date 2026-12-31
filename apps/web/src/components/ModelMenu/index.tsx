import { Field } from 'components/ui/Field';
import { Menu } from 'components/ui/Menu';
import type { Select } from 'components/ui/Select';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './ModelMenu.scss';

/** A choice of models. The latest are in the list, and those that a newer one replaced in a second list beside it. */
export function ModelMenu({ label, name = label, hint, hideLabel, className, look = 'field', value, options, older, disabled, onChange }: ModelMenu.Props) {
  const { t } = useTranslation();
  const chosen = [...options, ...older].find(option => option.value === value);
  const shown = chosen?.chosenLabel ?? chosen?.label ?? value;
  const toItem = (option: Select.Option): Menu.Item => ({
    id: option.value,
    label: option.label,
    chosen: option.value === value,
    onSelect: () => {
      if (option.value !== value) onChange(option.value);
    },
  });

  return (
    <Field {...{ label, hint, hideLabel, className }}>
      {({ id, 'aria-describedby': describedBy }) => (
        <Menu
          // The button has to say what is chosen too, which a select says by itself.
          label={`${name}: ${shown}`}
          align="start"
          buttonClassName={look === 'text' ? cssClasses.text : cssClasses.field}
          buttonProps={{ id, 'aria-describedby': describedBy, disabled }}
          trigger={
            <>
              <span className={cssClasses.chosen}>{shown}</span>
              {look === 'field' && <ChevronDown className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />}
            </>
          }
          items={[...options.map(toItem), ...(older.length > 0 ? [{ id: 'older models', label: t('models.older'), separated: true, items: older.map(toItem) }] : [])]}
        />
      )}
    </Field>
  );
}

export namespace ModelMenu {
  export interface Props extends Pick<Field.Shared, 'label' | 'hint' | 'hideLabel' | 'className'> {
    /** Names the button where several have the same label. Default: the label. */
    name?: string;
    /** `text` stands among other controls as words, with nothing drawn around them until they are pointed at. */
    look?: 'field' | 'text';
    value: string;
    /** The latest models, and what else can be chosen in place of one. */
    options: readonly Select.Option[];
    older: readonly Select.Option[];
    disabled?: boolean;
    onChange: (value: string) => void;
  }
}
