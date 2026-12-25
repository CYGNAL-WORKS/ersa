//! An Antigravity session's questions through Core's API: asked, answered and
//! declined, against the stand-in CLI.

use serde_json::{Value, json};

use crate::permissions::{Asking, of_type};

/// A session whose agent has asked the stand-in's question about fruit: one
/// choice of `Apple` ("1") or `Pear` ("2"), or the person's own words.
async fn fruit() -> Asking {
    Asking::until("Ask me which fruit I like", "question.asked", 1).await
}

fn answer(asking: &Asking, answers: Value) -> Value {
    let request_id = &asking.requests[0]["request_id"];
    json!({ "id": asking.id, "request_id": request_id, "answers": answers })
}

fn chosen(option: &str) -> Value {
    json!([{ "id": "q1", "value": option, "own_words": false }])
}

/// Sends `reply`, and returns the `question.answered` that follows.
async fn answered(asking: &mut Asking, reply: Value) -> Value {
    asking.client.result("session.answer_question", reply).await;
    let events = asking.finish().await;
    let [one] = of_type(&events, "question.answered")[..] else {
        panic!("{events:?}");
    };
    one.clone()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn an_option_goes_back_as_its_const() {
    let mut asking = fruit().await;
    let asked = asking.requests[0].clone();
    assert_eq!(
        asked["questions"],
        json!([{
            "id": "q1",
            "text": "Which fruit do you like?",
            "options": [{ "id": "1", "label": "Apple" }, { "id": "2", "label": "Pear" }],
            "multi_select": false,
            "takes_text": true,
        }])
    );
    assert_eq!(asking.waiting().await.1, [asked["request_id"].clone()]);

    let reply = answer(&asking, chosen("2"));
    let event = answered(&mut asking, reply).await;

    assert_eq!(
        asking.answers(),
        [json!({ "action": "accept", "content": { "q1": "2" } })]
    );
    assert_eq!(event["answers"], chosen("2"));
    assert_eq!(event["declined"], false);
    assert_eq!(event["answered_by"], "user");
    assert!(asking.waiting().await.1.is_empty());
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn the_persons_own_words_go_back_in_the_other_field() {
    let mut asking = fruit().await;
    let words = json!([{ "id": "q1", "value": "mango", "own_words": true }]);

    let reply = answer(&asking, words.clone());
    let event = answered(&mut asking, reply).await;

    assert_eq!(
        asking.answers(),
        [json!({ "action": "accept", "content": { "q1_other": "mango" } })]
    );
    assert_eq!(event["answers"], words);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn declining_goes_back_as_decline() {
    let mut asking = fruit().await;
    let mut reply = answer(&asking, json!([]));
    reply["declined"] = json!(true);

    let event = answered(&mut asking, reply).await;

    assert_eq!(asking.answers(), [json!({ "action": "decline" })]);
    assert_eq!(event["declined"], true);
    assert_eq!(event["answers"], json!([]));
    assert_eq!(event["answered_by"], "user");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R20
#[tokio::test(flavor = "multi_thread")]
async fn a_form_of_another_shape_is_canceled_and_never_shown() {
    // Its field has an `enum` and no `q<n>` name. The turn goes on only once
    // the stand-in has its answer.
    let mut asking = Asking::until("Choose between red and blue", "question.asked", 0).await;

    let events = asking.finish().await;

    assert_eq!(asking.answers(), [json!({ "action": "cancel" })]);
    assert!(of_type(&events, "question.asked").is_empty(), "{events:?}");
    assert!(
        of_type(&events, "question.answered").is_empty(),
        "{events:?}"
    );
    assert!(asking.waiting().await.1.is_empty());
}

// verifies: PROTO-CORE-API-R63
// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn an_answer_that_does_not_fit_is_refused_and_the_question_stays() {
    let mut asking = fruit().await;
    let one = json!({ "id": "q1", "value": "1", "own_words": false });
    let unfit = [
        json!([]),
        json!([one, one]),
        json!([one, { "id": "q2", "value": "1", "own_words": false }]),
        chosen("3"),
        json!([{ "id": "q1", "value": ["1"], "own_words": false }]),
    ];

    for answers in unfit {
        let reply = answer(&asking, answers.clone());
        let error = asking.client.error("session.answer_question", reply).await;
        assert_eq!(error["data"]["kind"], "invalid_state", "{answers}: {error}");
    }
    assert!(asking.answers().is_empty());

    let reply = answer(&asking, chosen("1"));
    answered(&mut asking, reply).await;
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn an_answer_reaches_only_the_request_it_names() {
    let mut asking = fruit().await;
    let request_id = asking.requests[0]["request_id"].clone();
    let (_, server_id) = request_id.as_str().unwrap().rsplit_once('/').unwrap();
    // The last is the right server's id for another run's call.
    for other in ["nothing", &format!("other/{server_id}")] {
        let mut reply = answer(&asking, chosen("1"));
        reply["request_id"] = json!(other);
        let error = asking.client.error("session.answer_question", reply).await;
        assert_eq!(error["data"]["kind"], "not_found", "{other}: {error}");
    }
    // A question is not a permission request.
    let decision = asking.decision(0, "allow");
    let error = asking
        .client
        .error("session.decide_permission", decision)
        .await;
    assert_eq!(error["data"]["kind"], "not_found", "{error}");
    assert!(asking.answers().is_empty());
}

// verifies: PROTO-ANTIGRAVITY-ACP-R18
#[tokio::test(flavor = "multi_thread")]
async fn a_permission_request_takes_no_answer_to_a_question() {
    let mut asking = Asking::after("Run `echo one`", 1).await;

    let reply = answer(&asking, chosen("1"));
    let error = asking.client.error("session.answer_question", reply).await;

    assert_eq!(error["data"]["kind"], "not_found", "{error}");
    assert!(asking.answers().is_empty());
}

/// The stand-in's form of two questions, as fixture 16 records it: several
/// colours of three, then one of cats or dogs.
async fn two() -> Asking {
    let text = "Ask me two questions at the same time";
    Asking::until(text, "question.asked", 1).await
}

fn both(colours: Value, pet: Value) -> Value {
    json!([
        { "id": "q1", "value": colours, "own_words": false },
        { "id": "q2", "value": pet, "own_words": false },
    ])
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn several_options_go_back_as_a_list_of_consts() {
    let mut asking = two().await;
    let asked = &asking.requests[0]["questions"];
    assert_eq!(asked[0]["multi_select"], true);
    assert_eq!(
        asked[0]["options"][2],
        json!({ "id": "3", "label": "Green" })
    );
    assert_eq!(asked[1]["multi_select"], false);
    let picked = both(json!(["1", "2"]), json!("1"));

    let reply = answer(&asking, picked.clone());
    let event = answered(&mut asking, reply).await;

    assert_eq!(
        asking.answers(),
        [json!({ "action": "accept", "content": { "q1": ["1", "2"], "q2": "1" } })]
    );
    assert_eq!(event["answers"], picked);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn one_id_for_a_question_that_takes_several_goes_as_a_list() {
    let mut asking = two().await;

    let reply = answer(&asking, both(json!("3"), json!("2")));
    answered(&mut asking, reply).await;

    assert_eq!(
        asking.answers(),
        [json!({ "action": "accept", "content": { "q1": ["3"], "q2": "2" } })]
    );
}

// verifies: PROTO-CORE-API-R63
#[tokio::test(flavor = "multi_thread")]
async fn a_list_that_does_not_fit_is_refused() {
    let mut asking = two().await;
    let unfit = [
        both(json!(["1", "1"]), json!("1")),
        both(json!(["4"]), json!("1")),
        both(json!(["1"]), json!(["1"])),
    ];

    for answers in unfit {
        let reply = answer(&asking, answers.clone());
        let error = asking.client.error("session.answer_question", reply).await;
        assert_eq!(error["data"]["kind"], "invalid_state", "{answers}: {error}");
    }
    assert!(asking.answers().is_empty());
}

/// Words the server has no field for, and words that are no one string.
// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[tokio::test(flavor = "multi_thread")]
async fn own_words_the_form_cannot_hold_are_refused() {
    let text = "Ask me which fruit, from the list alone";
    let mut asking = Asking::until(text, "question.asked", 1).await;
    assert_eq!(asking.requests[0]["questions"][0]["takes_text"], false);

    for words in [json!("mango"), json!(["mango"])] {
        let answers = json!([{ "id": "q1", "value": words, "own_words": true }]);
        let reply = answer(&asking, answers);
        let error = asking.client.error("session.answer_question", reply).await;
        assert_eq!(error["data"]["kind"], "invalid_state", "{words}: {error}");
    }
    assert!(asking.answers().is_empty());

    let reply = answer(&asking, chosen("1"));
    answered(&mut asking, reply).await;
}
