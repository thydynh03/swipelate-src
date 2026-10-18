// Settings → Writing: how "Trau chuốt" polishes text, and with which AI.
import { openUrl } from "@tauri-apps/plugin-opener";
import { POLISH_TONES, Settings as Config, WRITING_ENGINE_NAMES } from "./types";
import { useT } from "./i18n";
import { formatHotkey, shortcutFrom } from "./hotkey";

type Props = {
  config: Config;
  update: (patch: Partial<Config>) => void;
  t: ReturnType<typeof useT>;
};

// Google's OpenAI-compatible endpoint, for a free Gemini key.
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
const GEMINI_MODEL = "gemini-flash-lite-latest";

export default function Writing({ config, update, t }: Props) {
  return (
    <>
      <div className="card-box">
        <h3>
          <span>{t.writing_title}</span>
        </h3>
        <p className="hint">{t.writing_intro}</p>
        <label className="row">
          <span>{t.polish_hotkey}</span>
          <input
            className="hotkey"
            title={t.clipboard_hotkey_hint}
            readOnly
            value={formatHotkey(config.polish_hotkey)}
            onKeyDown={(e) => {
              e.preventDefault();
              if (e.key === "Backspace" || e.key === "Delete") return update({ polish_hotkey: "" });
              const shortcut = shortcutFrom(e);
              if (shortcut) update({ polish_hotkey: shortcut });
            }}
          />
        </label>
        <label className="row">
          <span>{t.polish_default_tone}</span>
          <select value={config.polish_tone} onChange={(e) => update({ polish_tone: e.target.value as Config["polish_tone"] })}>
            {POLISH_TONES.map((tone) => (
              <option key={tone} value={tone}>
                {t[`polish_tone_${tone}`]}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          <span>{t.polish_engine}</span>
          <select value={config.polish_engine} onChange={(e) => update({ polish_engine: e.target.value as Config["polish_engine"] })}>
            <option value="auto">{t.polish_engine_auto}</option>
            {Object.entries(WRITING_ENGINE_NAMES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <p className="hint">{t.polish_engine_hint}</p>
      </div>

      <div className="card-box">
        <h3>
          <span>{t.writing_claude_title}</span>
        </h3>
        <label className="row">
          <span>Anthropic (Claude) API Key</span>
          <input type="password" defaultValue={config.anthropic_key} onBlur={(e) => update({ anthropic_key: e.target.value.trim() })} />
        </label>
        <label className="row">
          <span>{t.writing_model}</span>
          <select value={config.writing_model} onChange={(e) => update({ writing_model: e.target.value })}>
            <option value="claude-haiku-5-5">{t.writing_model_haiku}</option>
            <option value="claude-sonnet-5-5">{t.writing_model_sonnet}</option>
          </select>
        </label>
        <button className="link" onClick={() => openUrl("https://console.anthropic.com/settings/keys")}>
          {t.writing_get_claude_key}
        </button>
      </div>

      <div className="card-box">
        <h3>
          <span>{t.openai_title}</span>
        </h3>
        <label className="row">
          <span>{t.api_url}</span>
          <input key={`base-${config.openai_base}`} defaultValue={config.openai_base} onBlur={(e) => update({ openai_base: e.target.value.trim() })} />
        </label>
        <label className="row">
          <span>{t.model_name}</span>
          <input key={`model-${config.openai_model}`} defaultValue={config.openai_model} onBlur={(e) => update({ openai_model: e.target.value.trim() })} />
        </label>
        <label className="row">
          <span>{t.api_key}</span>
          <input type="password" defaultValue={config.openai_key} onBlur={(e) => update({ openai_key: e.target.value.trim() })} />
        </label>
        <details className="guide">
          <summary>{t.gemini_guide_title}</summary>
          <ol>
            <li>
              {t.gemini_step1}{" "}
              <button className="link" onClick={() => openUrl("https://aistudio.google.com/apikey")}>
                aistudio.google.com/apikey
              </button>
            </li>
            <li>{t.gemini_step2}</li>
            <li>{t.gemini_step3}</li>
          </ol>
          <button onClick={() => update({ openai_base: GEMINI_BASE, openai_model: GEMINI_MODEL })}>{t.gemini_fill}</button>
          <p className="hint">{t.gemini_note}</p>
        </details>
        <p className="hint">{t.ollama_hint}</p>
      </div>

      <div className="card-box">
        <h3>
          <span>{t.writing_privacy_title}</span>
        </h3>
        <p className="hint">{t.writing_privacy}</p>
      </div>
    </>
  );
}
