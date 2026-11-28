//! What the Shell lets reach the system's opener for a link the person
//! chose: a web address exactly as given, and an email address whose `"`
//! and space are escaped (FLOW-READ-TRANSCRIPT-R03, R17). Nothing here
//! opens anything: only the check that comes before opening runs.

use ersa_shell::opener::openable_link;

/// `link` as it would reach the system, or none when it is refused.
fn reaching(link: &str) -> Option<String> {
    openable_link(link).map(String::from)
}

// verifies: FLOW-READ-TRANSCRIPT-R03
// verifies: FLOW-SIGN-IN-R04
#[test]
fn a_web_address_with_a_query_string_reaches_the_system_as_given() {
    // Shaped like a sign-in address; every value is made up.
    let sign_in = "https://example.com/oauth/authorize?code=true\
        &client_id=00000000-0000-4000-8000-000000000000\
        &redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback\
        &scope=org%3Acreate_api_key+user%3Aprofile&state=a,b,c";
    for address in [sign_in, "https://example.com/?a=1&b=2,3"] {
        assert_eq!(reaching(address).as_deref(), Some(address));
    }
}

// verifies: FLOW-READ-TRANSCRIPT-R17
#[test]
fn an_email_address_reaches_the_system_with_each_quote_and_space_escaped() {
    // Each `"` and space is escaped, and nothing is removed: the recipient
    // and the subject are still all there.
    assert_eq!(
        reaching("mailto:a\" -x b@example.com?subject=Hi there").as_deref(),
        Some("mailto:a%22%20-x%20b@example.com?subject=Hi%20there")
    );
    // An address with neither comes back as it was.
    assert_eq!(
        reaching("mailto:team@example.com?subject=Hello").as_deref(),
        Some("mailto:team@example.com?subject=Hello")
    );
}
