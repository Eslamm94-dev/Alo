import { Fps, Level, Resolution, Settings } from '../lib/store';
import { features } from '../lib/features';

function Seg<T extends string | number>(props: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <fieldset className="field" disabled={props.disabled}>
      <legend>{props.label}</legend>
      <div className="seg">
        {props.options.map(([v, text]) => (
          <button key={v} type="button" className={props.value === v ? 'on' : ''} aria-pressed={props.value === v} onClick={() => props.onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const levels: [Level, string][] = [['lowest', 'Lowest'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];

export function QualityFields({ settings: s, onChange }: { settings: Settings; onChange: (p: Partial<Settings>) => void }) {
  return (
    <>
      <label className="switch">
        <input type="checkbox" checked={s.lowData} onChange={(e) => onChange({ lowData: e.target.checked })} />
        <span>
          <b>Low Data Mode</b>
          <small>Lowest audio, 96p at 10 fps and lowest screen sharing for what you send. Your choices below return when you turn it off.</small>
        </span>
      </label>
      <Seg label="Audio" value={s.audio} disabled={s.lowData} options={levels} onChange={(audio) => onChange({ audio })} />
      <Seg
        label="Video resolution"
        value={s.resolution}
        disabled={s.lowData}
        options={([96, 144, 240, 360, 480, 720] as Resolution[]).map((r) => [r, `${r}p`])}
        onChange={(resolution) => onChange({ resolution })}
      />
      <Seg label="Frame rate" value={s.fps} disabled={s.lowData} options={([10, 15, 24, 30] as Fps[]).map((f) => [f, `${f} fps`])} onChange={(fps) => onChange({ fps })} />
      {features.screenShare && <Seg label="Screen sharing" value={s.screen} disabled={s.lowData} options={levels} onChange={(screen) => onChange({ screen })} />}
      <p className="muted">
        These set what you send. Actual quality depends on your hardware, browser and network; the browser may still adapt on a weak connection.
      </p>
    </>
  );
}

export function NetworkFields({ settings: s, onChange }: { settings: Settings; onChange: (p: Partial<Settings>) => void }) {
  return (
    <>
      <label className="switch">
        <input type="checkbox" checked={s.stunEnabled} onChange={(e) => onChange({ stunEnabled: e.target.checked })} />
        <span>
          <b>Use a STUN server (external)</b>
          <small>
            On by default. It helps calls connect across different networks. Without it, calls usually work only on the same network. The server you enter sees your IP address, never your audio or video. It is not a relay, so some networks will still fail.
          </small>
        </span>
      </label>
      {s.stunEnabled && (
        <label className="field">
          <span>STUN server address</span>
          <input type="text" value={s.stunUrl} onChange={(e) => onChange({ stunUrl: e.target.value })} spellCheck={false} autoCapitalize="off" />
        </label>
      )}
    </>
  );
}
