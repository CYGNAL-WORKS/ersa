//! The agent's questions (PROTO-ANTIGRAVITY-ACP, Questions): the form of an
//! `elicitation/create` as `question.asked`, an answer in Ersa's words as the
//! form's `content`, and that content read back as `question.answered`'s
//! answers.
//!
//! The form holds, for question n, the field `q<n>` with its options and the
//! field `q<n>_other` for the person's own words. Ersa keeps the field's name
//! as the question's id and each option's `const` as the option's.

use ersa_protocol::events::{Answer, AnswerValue, Question, QuestionOption};
use serde_json::{Map, Value};

/// The server's request for the person's answer.
pub(crate) const ELICITATION: &str = "elicitation/create";

/// What the name of a question's own-words field ends in.
const OTHER: &str = "_other";

/// The questions of an elicitation's params, in the order of their numbers;
/// `None` when they are not a form of the shape Questions gives, so no part of
/// it is shown as if it were all of it (PROTO-ANTIGRAVITY-ACP-R20).
pub(crate) fn asked(params: &Value) -> Option<Vec<Question>> {
    if params["mode"] != "form" {
        return None;
    }
    let fields = params["requestedSchema"]["properties"].as_object()?;
    let mut questions = Vec::new();
    for (name, field) in fields {
        // A question's own-words field is read with its question.
        if let Some(of) = name.strip_suffix(OTHER) {
            number(of).filter(|_| fields.contains_key(of))?;
            continue;
        }
        let multi_select = field["type"] == "array";
        let listed = if multi_select {
            &field["items"]["anyOf"]
        } else {
            &field["oneOf"]
        };
        let options = listed.as_array()?.iter().map(option);
        let options = options.collect::<Option<Vec<_>>>()?;
        if options.is_empty() {
            return None;
        }
        let question = Question {
            id: name.clone(),
            text: field["title"].as_str()?.to_string(),
            header: None,
            options: Some(options),
            multi_select,
            takes_text: fields.contains_key(&format!("{name}{OTHER}")),
        };
        questions.push((number(name)?, question));
    }
    // By number: as names, `q10` comes before `q2`.
    questions.sort_by_key(|(number, _)| *number);
    let questions: Vec<Question> = questions.into_iter().map(|(_, q)| q).collect();
    (!questions.is_empty()).then_some(questions)
}

/// The n of the field name `q<n>`.
fn number(name: &str) -> Option<u32> {
    name.strip_prefix('q')?.parse().ok()
}

fn option(choice: &Value) -> Option<QuestionOption> {
    Some(QuestionOption {
        id: choice["const"].as_str()?.to_string(),
        label: choice["title"].as_str()?.to_string(),
        description: None,
    })
}

/// The `content` the server takes for `answers` to `questions`. Refused, with
/// the reason, unless every question has exactly one answer and each option id
/// is one its question offers (PROTO-CORE-API-R63).
pub(crate) fn content(
    questions: &[Question],
    answers: &[Answer],
) -> Result<Map<String, Value>, String> {
    let mut content = Map::new();
    let mut answered = Vec::new();
    for answer in answers {
        let question = questions
            .iter()
            .find(|q| q.id == answer.id)
            .ok_or_else(|| format!("no question {} was asked", answer.id))?;
        let id = &question.id;
        if answered.contains(&id) {
            return Err(format!("question {id} has more than one answer"));
        }
        answered.push(id);
        let (field, value) = if answer.own_words {
            let AnswerValue::One(words) = &answer.value else {
                return Err(format!("the own words for question {id} are a list"));
            };
            if !question.takes_text {
                return Err(format!("question {id} takes only its options"));
            }
            (format!("{id}{OTHER}"), words.clone().into())
        } else {
            (id.clone(), chosen(question, &answer.value)?)
        };
        content.insert(field, value);
    }
    match questions.iter().find(|q| !answered.contains(&&q.id)) {
        Some(left) => Err(format!("question {} has no answer", left.id)),
        None => Ok(content),
    }
}

/// The options `value` chooses, as the question's field takes them: one
/// `const`, or a list of them where several may be chosen.
fn chosen(question: &Question, value: &AnswerValue) -> Result<Value, String> {
    let id = &question.id;
    let picked: Vec<&String> = match value {
        AnswerValue::One(option) => vec![option],
        AnswerValue::Many(options) if question.multi_select => options.iter().collect(),
        AnswerValue::Many(_) => return Err(format!("question {id} takes one option, not a list")),
    };
    let options = question.options.as_deref().unwrap_or_default();
    for (n, option) in picked.iter().enumerate() {
        if !options.iter().any(|o| o.id == **option) {
            return Err(format!("question {id} offers no option {option}"));
        }
        if picked[..n].contains(option) {
            return Err(format!("option {option} is chosen twice for question {id}"));
        }
    }
    Ok(match picked[..] {
        [one] if !question.multi_select => one.clone().into(),
        _ => picked.into_iter().cloned().collect::<Vec<_>>().into(),
    })
}

/// The answers `content` gives `questions`, in question order; a question it
/// says nothing of gets none. Where it holds both an option and words, the
/// option is the answer.
pub(crate) fn answers(questions: &[Question], content: &Value) -> Vec<Answer> {
    let of = |question: &Question| {
        let words = &content[format!("{}{OTHER}", question.id)];
        let (value, own_words) = match &content[&question.id] {
            Value::Null => (AnswerValue::One(words.as_str()?.to_string()), true),
            chosen => (serde_json::from_value(chosen.clone()).ok()?, false),
        };
        Some(Answer {
            id: question.id.clone(),
            value,
            own_words,
        })
    };
    questions.iter().filter_map(of).collect()
}
