CREATE TABLE forwarding_addresses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_address TEXT NOT NULL,
  challenge TEXT UNIQUE,
  PRIMARY KEY (user_id, email_address)
);

-- Pending requests never reserve a mailbox for someone who can't send from it.
CREATE UNIQUE INDEX verified_forwarding_address ON forwarding_addresses(email_address) WHERE challenge IS NULL;
