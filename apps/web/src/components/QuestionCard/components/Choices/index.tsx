import { optionLetter, type QuestionOption, type QuestionView } from '@orc/contracts';
import classnames from 'classnames';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { hasShortOptions } from 'utils/question';
import { answerKeys, Keys } from '../Keys';
import cssClasses from './Choices.scss';

/** The letter, the name and what choosing it means. `idOf` ties them to the control they describe. */
function About({ option, index, idOf }: { option: QuestionOption; index: number; idOf: (part: string) => string }) {
  const { t } = useTranslation();
  return (
    <>
      <span id={idOf('letter')} className={cssClasses.tile}>
        {optionLetter(index)}
      </span>
      <span className={cssClasses.about}>
        <span className={cssClasses.title}>
          <span id={idOf('name')} className={cssClasses.name}>
            {option.label}
          </span>
          {option.recommended && (
            <Badge id={idOf('badge')} tone="accent">
              {t('needs.choice_recommended')}
            </Badge>
          )}
        </span>
        {option.explanation !== undefined && (
          <span id={idOf('explanation')} className={cssClasses.explanation}>
            {option.explanation}
          </span>
        )}
      </span>
    </>
  );
}

/**
 * The suggested answers. With one to choose, a press sends it. With several they are ticked, and the
 * card has the button that sends them.
 */
export function Choices({ question, chosen, disabled, hasKeys, onChoose, onToggle }: Choices.Props) {
  const { t } = useTranslation();
  const id = React.useId();
  const { options, multiple } = question;

  if (hasShortOptions(question)) {
    return (
      <div className={cssClasses.buttons}>
        {options.map((option, index) => (
          <Button
            key={index}
            kind={option.recommended ? 'primary' : 'secondary'}
            className={cssClasses.button}
            disabled={disabled}
            aria-keyshortcuts={option.recommended && hasKeys ? answerKeys() : undefined}
            onClick={() => onChoose(option.label)}
          >
            {option.label}
            {option.recommended && <span className={cssClasses.hidden}>{t('needs.choice_recommended')}</span>}
            {option.recommended && hasKeys && <Keys />}
          </Button>
        ))}
      </div>
    );
  }

  return (
    <ul className={cssClasses.list} aria-label={t(multiple ? 'needs.choose_several' : 'needs.choose_one')}>
      {options.map((option, index) => {
        const idOf = (part: string) => `${id}-${index}-${part}`;
        const names = {
          'aria-labelledby': ['letter', 'name', ...(option.recommended ? ['badge'] : [])].map(idOf).join(' '),
          'aria-describedby': option.explanation === undefined ? undefined : idOf('explanation'),
        };
        return (
          <li key={index}>
            {multiple ? (
              <label className={classnames(cssClasses.row, chosen.includes(option.label) && cssClasses.chosen)}>
                <input
                  type="checkbox"
                  className={cssClasses.box}
                  checked={chosen.includes(option.label)}
                  disabled={disabled}
                  onChange={() => onToggle(option.label)}
                  {...names}
                />
                <About option={option} index={index} idOf={idOf} />
              </label>
            ) : (
              <button
                type="button"
                className={classnames(cssClasses.row, option.recommended && cssClasses.recommended)}
                disabled={disabled}
                aria-keyshortcuts={option.recommended && hasKeys ? answerKeys() : undefined}
                onClick={() => onChoose(option.label)}
                {...names}
              >
                <About option={option} index={index} idOf={idOf} />
                {option.recommended && hasKeys && <Keys />}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export namespace Choices {
  export interface Props {
    question: Pick<QuestionView, 'options' | 'multiple'>;
    /** The labels that are ticked. */
    chosen: readonly string[];
    disabled: boolean;
    /** Whether the keys send the recommended option now. They don't while an answer is being written. */
    hasKeys: boolean;
    /** Sends this one. */
    onChoose: (label: string) => void;
    onToggle: (label: string) => void;
  }
}
