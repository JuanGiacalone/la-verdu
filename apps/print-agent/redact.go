package main

import (
	"net/url"
	"strings"
)

// redactedToken is what replaces a credential in logs.
const redactedToken = "REDACTED"

// redactURL masks the token query parameter of a URL so a credential never
// reaches the journal. Everything else stays readable for troubleshooting.
func redactURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return "<unparseable url>"
	}

	query := parsed.Query()
	if query.Has("token") {
		query.Set("token", redactedToken)
		parsed.RawQuery = query.Encode()
	}

	return parsed.String()
}

// redactSecret removes every occurrence of a known secret from a message.
// Connection errors can embed the dial URL, which carries the branch token.
func redactSecret(message, secret string) string {
	if secret == "" {
		return message
	}
	return strings.ReplaceAll(message, secret, redactedToken)
}
