import { APP_NAME, linkAddressSchema } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { TextField } from 'components/ui/TextField';
import { useSystem } from 'hooks/useSystem';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import choices from 'routes/ProjectSettings/components/shared.scss';
import { typedLinkCode } from 'utils/typedCode';
import { useFinding } from '../../useFinding';
import cssClasses from './JoinForm.scss';

/**
 * Where the code is typed: which computer shows it, and the code. Anybody in the network can answer a search, so
 * a found one is only an address to pick. None is picked beforehand, not even when it is the only one.
 */
export function JoinForm({ address, code, busy, onAddress, onCode, onSubmit, onCancel }: JoinForm.Props) {
  const { t } = useTranslation();
  // Asks the owner once whether a program may use the home network, and after a no it finds nothing and says nothing.
  const isMac = useSystem()?.system === 'macos';
  const { found, looking, look } = useFinding();
  // An address that is there already was typed, or picked from an earlier search.
  const [isTyping, setIsTyping] = React.useState(address !== '');
  const [problems, setProblems] = React.useState<{ address?: string; code?: string }>({});
  const radioName = React.useId();
  const pickErrorId = React.useId();
  const isFound = found.some(machine => machine.address === address);
  const isField = found.length === 0 || (isTyping && !isFound);
  const hasSameNames = new Set(found.map(({ name }) => name.toLowerCase())).size < found.length;

  return (
    <form
      className={cssClasses.form}
      noValidate
      onSubmit={event => {
        event.preventDefault();
        const target = linkAddressSchema.safeParse(address);
        const withCode = typedLinkCode(code);
        setProblems({
          ...(!target.success && { address: t(isField ? 'linked.add.join.address_invalid' : 'linked.add.join.pick') }),
          ...(withCode === null && { code: t('linked.add.join.code_invalid') }),
        });
        if (target.success && withCode !== null) onSubmit(target.data, withCode);
      }}
    >
      <div className={cssClasses.search}>
        <div role="status">
          {looking ? (
            <p className={cssClasses.looking}>
              <Spinner size="sm" />
              {t('linked.add.join.looking')}
            </p>
          ) : (
            found.length === 0 && (
              <p>
                {t('linked.add.join.none')}
                {isMac && ` ${t('linked.add.join.none_mac', { app: APP_NAME })}`}
              </p>
            )
          )}
          {hasSameNames && <p className={choices.warn}>{t('linked.add.join.same_name')}</p>}
        </div>
        {!looking && (
          <Button size="sm" onClick={() => void look()}>
            {t('linked.add.join.look')}
          </Button>
        )}
      </div>
      {found.length > 0 && (
        <fieldset className={cssClasses.found} aria-describedby={problems.address && !isField ? pickErrorId : undefined}>
          <legend className={cssClasses.legend}>
            {t('linked.add.join.found')}
            <small>{t('linked.add.join.found_hint')}</small>
          </legend>
          <div className={cssClasses.options}>
            {found.map(machine => (
              <label key={machine.address} className={choices.choice}>
                <input
                  type="radio"
                  name={radioName}
                  checked={machine.address === address}
                  onChange={() => {
                    setIsTyping(false);
                    onAddress(machine.address);
                  }}
                />
                <span>
                  <span className={choices.name}>{machine.name}</span>
                  <small>{machine.address}</small>
                </span>
              </label>
            ))}
            <label className={choices.choice}>
              <input
                type="radio"
                name={radioName}
                checked={isField}
                onChange={() => {
                  setIsTyping(true);
                  onAddress('');
                }}
              />
              <span className={choices.name}>{t('linked.add.join.type')}</span>
            </label>
          </div>
          {problems.address && !isField && (
            <p id={pickErrorId} className={choices.failure}>
              {problems.address}
            </p>
          )}
        </fieldset>
      )}
      {isField && (
        <TextField
          label={t('linked.add.join.address')}
          hint={t('linked.add.join.address_hint')}
          error={problems.address}
          value={address}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          // The field stays where somebody is about to type, also when a computer is found in the meantime.
          onFocus={() => setIsTyping(true)}
          onChange={event => onAddress(event.target.value)}
        />
      )}
      <TextField
        label={t('linked.add.join.code')}
        hint={t('linked.add.join.code_hint')}
        error={problems.code}
        value={code}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        onChange={event => onCode(event.target.value)}
      />
      <div className={cssClasses.buttons}>
        <Button type="submit" kind="primary" loading={busy}>
          {t('linked.add.join.submit')}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t('linked.add.cancel')}
        </Button>
      </div>
    </form>
  );
}

export namespace JoinForm {
  export interface Props {
    address: string;
    /** As it was typed. */
    code: string;
    busy: boolean;
    onAddress: (address: string) => void;
    onCode: (code: string) => void;
    /** Only ever gets what has the right shape. */
    onSubmit: (address: string, code: string) => void;
    onCancel: () => void;
  }
}
