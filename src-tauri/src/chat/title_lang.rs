//! Conversation-language resolution and prompt directives for thread title generation.
//! Anchors strictly to human user prose (stripping code blocks, inline code, URLs, and paths),
//! uses app UI locale only as a weak tie-breaker when prose carries zero language signal,
//! and leaves non-ES/EN conversations untouched.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TitleLanguage {
    Spanish,
    English,
    ConversationDefault,
}

const ES_STRONG_WORDS: &[&str] = &[
    "el", "la", "los", "las", "un", "una", "unos", "unas", "del", "al", "en", "que", "qué",
    "por", "para", "con", "sin", "como", "cómo", "pero", "porque", "cuando", "cuándo", "donde",
    "dónde", "este", "esta", "estos", "estas", "ese", "esa", "esto", "eso", "muy", "más",
    "también", "tengo", "quiero", "necesito", "puedo", "puedes", "podés", "podrías", "podríamos",
    "quería", "estoy", "está", "están", "estaría", "gustaría", "son", "ser", "hay", "hacer",
    "arreglar", "arregla", "arreglá", "corregir", "corrige", "corregí", "cambiar", "cambiá",
    "crear", "creá", "agregar", "agrega", "agregá", "quitar", "quitá", "hola", "buenas", "mira",
    "che", "oye", "sobre", "entre", "hasta", "desde", "ya", "sí", "aquí", "acá", "ahora",
    "después", "antes", "todo", "todos", "todas", "algo", "nada", "otro", "otra", "otros",
    "otras", "mismo", "bien", "puede", "debe", "hace", "sale", "aparece", "funciona", "queda",
    "quedó", "pasa", "sería", "podría", "tener", "tenemos", "vamos", "necesitamos", "mejorar",
    "revisar", "compactar", "guardar", "guardados", "modelo", "modelos", "selector", "idioma",
    "conversación", "conversaciones", "espacio", "altura", "equipo", "reinicio", "formato",
    "mayúsculas", "guión", "siempre", "inclusive", "harto", "últimamente", "básicamente",
];

const EN_STRONG_WORDS: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "these", "those", "from", "into", "about",
    "what", "when", "where", "which", "why", "how", "who", "should", "would", "could", "can",
    "will", "shall", "must", "have", "has", "had", "been", "being", "are", "was", "were", "not",
    "don't", "doesn't", "didn't", "won't", "can't", "isn't", "aren't", "it's", "i'm", "i'd",
    "i'll", "we're", "you're", "there", "here", "your", "our", "their", "its", "they", "them",
    "him", "her", "his", "she", "you", "but", "because", "also", "just", "only", "very", "more",
    "some", "any", "all", "both", "each", "every", "other", "new", "old", "want", "need",
    "please", "thanks", "hello", "hey", "hi", "still", "already", "without", "through", "after",
    "before", "while", "between", "in", "to", "of", "is", "it", "we", "my",
];

const EN_TECH_VERBS: &[&str] = &[
    "fix", "add", "remove", "update", "create", "change", "check", "make", "run", "build",
    "show", "help", "refactor", "implement", "debug", "improve", "replace", "enable", "disable",
    "clean", "move", "rename", "resolve", "investigate",
];

const ES_TITLE_VERBS: &[&str] = &[
    "corregir", "corrige", "arreglar", "arregla", "agregar", "agrega", "añadir", "quitar",
    "eliminar", "actualizar", "crear", "cambiar", "revisar", "mejorar", "implementar", "depurar",
    "compactar", "optimizar", "refactorizar", "renombrar", "mover", "habilitar", "deshabilitar",
    "limpiar", "resolver", "investigar",
];

const OTHER_LANG_MARKERS: &[&str] = &[
    "le", "les", "des", "du", "dans", "pour", "avec", "une", "pas", "nous", "vous", "qui",
    "quoi", "comment", "être", "corrigez", "não", "você", "uma", "com", "isso", "muito",
    "também", "está", "der", "die", "das", "und", "nicht", "ist", "ein", "eine", "ich", "mit",
    "für", "auch", "wie", "kann", "bitte",
];

fn strip_non_prose(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_fence = false;
    let mut in_inline_code = false;
    let lines = raw.lines();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out.push(' ');
            continue;
        }
        if in_fence {
            continue;
        }
        for token in line.split_whitespace() {
            let tick_count = token.bytes().filter(|&b| b == b'`').count();
            if in_inline_code {
                if tick_count % 2 == 1 {
                    in_inline_code = false;
                }
                continue;
            }
            if token.starts_with('`') {
                if tick_count == 1 {
                    in_inline_code = true;
                }
                continue;
            }
            if token.contains("http://")
                || token.contains("https://")
                || token.contains(":\\")
                || token.starts_with('/')
                || token.contains('/')
            {
                continue;
            }
            out.push_str(token);
            out.push(' ');
        }
    }
    out
}

fn has_spanish_diacritic(word: &str) -> bool {
    word.chars().any(|ch| {
        matches!(
            ch,
            'ñ' | 'Ñ' | 'á' | 'Á' | 'é' | 'É' | 'í' | 'Í' | 'ó' | 'Ó' | 'ú' | 'Ú' | 'ü' | 'Ü'
                | '¿' | '¡'
        )
    })
}

fn has_other_script_or_marker(word: &str) -> bool {
    word.chars().any(|ch| {
        matches!(
            ch,
            'ç' | 'Ç' | 'ã' | 'Ã' | 'õ' | 'Õ' | 'ê' | 'Ê' | 'â' | 'Â' | 'î' | 'Î' | 'ô' | 'Ô'
                | 'û' | 'Û' | 'è' | 'È' | 'à' | 'À' | 'ù' | 'Ù' | 'ß' | 'ä' | 'Ä' | 'ö' | 'Ö'
                | '\u{3040}'..='\u{30ff}'
                | '\u{4e00}'..='\u{9fff}'
                | '\u{0400}'..='\u{04ff}'
                | '\u{0600}'..='\u{06ff}'
        )
    })
}

fn tokenize_prose(text: &str) -> Vec<String> {
    text.split(|ch: char| {
        !ch.is_alphabetic() && ch != '\'' && ch != '’' && ch != '¿' && ch != '¡'
    })
    .filter_map(|part| {
        let cleaned = part
            .trim_matches(|c: char| matches!(c, '\'' | '’' | '¿' | '¡'))
            .replace('’', "'")
            .to_lowercase();
        if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        }
    })
    .collect()
}

fn language_scores(text: &str) -> (usize, usize, usize, usize) {
    let prose = strip_non_prose(text);
    let tokens = tokenize_prose(&prose);
    let mut es_score = 0usize;
    let mut en_score = 0usize;
    let mut other_score = 0usize;

    for raw_token in prose.split_whitespace() {
        if raw_token.contains('¿') || raw_token.contains('¡') {
            es_score += 2;
        }
        if has_other_script_or_marker(raw_token) {
            other_score += 2;
        }
    }

    for token in &tokens {
        let t = token.as_str();
        if has_spanish_diacritic(t) && !matches!(t, "está" | "também") {
            es_score += 2;
        }
        if ES_STRONG_WORDS.contains(&t) {
            es_score += 2;
        }
        if EN_STRONG_WORDS.contains(&t) {
            en_score += 2;
        } else if EN_TECH_VERBS.contains(&t) {
            en_score += 1;
        }
        if OTHER_LANG_MARKERS.contains(&t) {
            other_score += 2;
        }
    }

    (es_score, en_score, other_score, tokens.len())
}

fn fallback_language(fallback_locale: &str) -> TitleLanguage {
    if fallback_locale.trim().to_ascii_lowercase().starts_with("es") {
        TitleLanguage::Spanish
    } else if fallback_locale.trim().to_ascii_lowercase().starts_with("en") {
        TitleLanguage::English
    } else {
        TitleLanguage::ConversationDefault
    }
}

/// Detects the dominant conversation language from human user prompts only.
/// Uses `fallback_locale` solely when user prose contains almost no linguistic signal
/// (e.g., pure code snippets or stack traces).
pub(crate) fn detect_title_language(prompts: &[String], fallback_locale: &str) -> TitleLanguage {
    if prompts.is_empty() {
        return fallback_language(fallback_locale);
    }
    let joined = prompts.join("\n");
    let (es_score, en_score, other_score, token_count) = language_scores(&joined);

    if other_score >= 4 && other_score >= es_score && other_score >= en_score {
        return TitleLanguage::ConversationDefault;
    }
    if es_score >= 2 && (es_score as f64) > (en_score as f64) * 1.25 {
        return TitleLanguage::Spanish;
    }
    if en_score >= 2 && (en_score as f64) > (es_score as f64) * 1.25 {
        return TitleLanguage::English;
    }
    if token_count <= 2 || (es_score == 0 && en_score == 0 && token_count <= 4) {
        return fallback_language(fallback_locale);
    }
    TitleLanguage::ConversationDefault
}

pub(crate) fn language_system_suffix(lang: TitleLanguage) -> &'static str {
    match lang {
        TitleLanguage::Spanish => {
            "\nMANDATORY OUTPUT LANGUAGE: Spanish. Write the title strictly in natural Spanish even if instructions, tool labels, logs, code, or technical identifiers are in English (keep proper nouns and code identifiers as-is)."
        }
        TitleLanguage::English => {
            "\nMANDATORY OUTPUT LANGUAGE: English. Write the title strictly in natural English even if quoted identifiers or excerpts contain another language."
        }
        TitleLanguage::ConversationDefault => "",
    }
}

pub(crate) fn apply_language_directive(
    base_system: &str,
    user_body: String,
    lang: TitleLanguage,
) -> (String, String) {
    let sys = format!("{base_system}{}", language_system_suffix(lang));
    let user = match lang {
        TitleLanguage::Spanish => format!("Target language: Spanish\n\n{user_body}"),
        TitleLanguage::English => format!("Target language: English\n\n{user_body}"),
        TitleLanguage::ConversationDefault => user_body,
    };
    (sys, user)
}

/// Returns true only when an upstream provider title clearly contradicts the
/// conversation's detected language (never rejecting neutral technical nouns).
pub(crate) fn provider_title_conflicts_with_language(title: &str, lang: TitleLanguage) -> bool {
    let (es_score, en_score, _other, _count) = language_scores(title);
    let first_word = tokenize_prose(title).into_iter().next().unwrap_or_default();
    match lang {
        TitleLanguage::Spanish => {
            es_score == 0 && (en_score >= 2 || EN_TECH_VERBS.contains(&first_word.as_str()))
        }
        TitleLanguage::English => {
            en_score == 0 && (es_score >= 2 || ES_TITLE_VERBS.contains(&first_word.as_str()))
        }
        TitleLanguage::ConversationDefault => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_conversation_language_from_user_prose_over_locale_and_code() {
        let es_prompts = vec![
            "Mira, el selector de modelos está muy alto y quiero hacer un fix en el build".to_string(),
        ];
        assert_eq!(detect_title_language(&es_prompts, "en"), TitleLanguage::Spanish);

        let en_prompts = vec![
            "Please tighten the model picker thinking panel height without changing the rail".to_string(),
        ];
        assert_eq!(detect_title_language(&en_prompts, "es"), TitleLanguage::English);

        let code_only = vec!["```ts\nconst selector = true;\n```".to_string()];
        assert_eq!(detect_title_language(&code_only, "es"), TitleLanguage::Spanish);
        assert_eq!(detect_title_language(&code_only, "en"), TitleLanguage::English);

        let fr_prompts = vec!["Corrigez le sélecteur de modèles pour réduire la hauteur".to_string()];
        assert_eq!(
            detect_title_language(&fr_prompts, "en"),
            TitleLanguage::ConversationDefault
        );
    }

    #[test]
    fn rejects_mismatched_provider_titles_and_keeps_neutral_ones() {
        assert!(provider_title_conflicts_with_language(
            "Fix model picker height",
            TitleLanguage::Spanish
        ));
        assert!(!provider_title_conflicts_with_language(
            "Selector de modelos compacto",
            TitleLanguage::Spanish
        ));
        assert!(!provider_title_conflicts_with_language(
            "ModelPickerPopover",
            TitleLanguage::Spanish
        ));
        assert!(provider_title_conflicts_with_language(
            "Corregir selector de modelos",
            TitleLanguage::English
        ));
        assert!(!provider_title_conflicts_with_language(
            "Implement FTS5 search",
            TitleLanguage::English
        ));
    }

    #[test]
    fn injects_explicit_language_directive_into_system_and_user_prompts() {
        let (sys, user) = apply_language_directive(
            "Base",
            "Conversation:\nUser: hola".to_string(),
            TitleLanguage::Spanish,
        );
        assert!(sys.contains("MANDATORY OUTPUT LANGUAGE: Spanish"));
        assert!(user.starts_with("Target language: Spanish\n\nConversation:\n"));

        let (sys_def, user_def) = apply_language_directive(
            "Base",
            "Conversation:\nUser: test".to_string(),
            TitleLanguage::ConversationDefault,
        );
        assert_eq!(sys_def, "Base");
        assert_eq!(user_def, "Conversation:\nUser: test");
    }
}
