-- Brújula, migration 0005: «Déjanos conocerte», the taste quiz.
-- Forward only. Additive for a build written against 0004.
--
--   1. taste_answers takes the seven questions of the quiz besides the three of the first design
--      (`TASTE_QUESTIONS` in src/contract/api.ts), and several answers to one question: the key
--      becomes (member, question, answer). A one-answer question is still one row at most; the API
--      checks it (`TASTE_MULTI_CHOICE`), the table checks that every answer belongs to its question.
--   2. grants for loyalty_service (0003): the API reads, writes and erases the answers (a withdrawal
--      of `personalisation` and a deletion erase them), as before.
--
-- No answer is ever copied anywhere else: not to the audit log, not to usage events.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. several answers per question, and only answers the question has
-- ---------------------------------------------------------------------------

ALTER TABLE taste_answers DROP CONSTRAINT taste_answers_pkey;
ALTER TABLE taste_answers ADD CONSTRAINT taste_answers_pkey PRIMARY KEY (member_id, question, answer);

ALTER TABLE taste_answers DROP CONSTRAINT taste_answers_question_check;
ALTER TABLE taste_answers ADD CONSTRAINT taste_answers_question_check CHECK (question IN ('drink', 'milk', 'food', 'profile', 'moment', 'home_brew', 'interests', 'coffee_style', 'flavour', 'pairing'));

ALTER TABLE taste_answers ADD CONSTRAINT taste_answers_pair_check CHECK (
  CASE question
    WHEN 'drink' THEN answer IN ('espresso', 'with_milk', 'filter', 'cold', 'no_coffee')
    WHEN 'milk' THEN answer IN ('whole', 'lactose_free', 'oat', 'almond', 'none')
    WHEN 'food' THEN answer IN ('pastry', 'cake', 'eggs', 'toast', 'bowl', 'just_coffee')
    WHEN 'profile' THEN answer IN ('paz', 'libre', 'rock', 'punk', 'surprise')
    WHEN 'moment' THEN answer IN ('morning', 'midday', 'afternoon')
    WHEN 'home_brew' THEN answer IN ('pour_over', 'french_press', 'moka_espresso', 'capsules', 'none')
    WHEN 'interests' THEN answer IN ('tastings', 'releases', 'classes', 'events')
    WHEN 'coffee_style' THEN answer IN ('black', 'with_milk', 'plant_milk')
    WHEN 'flavour' THEN answer IN ('classic', 'fruity', 'surprise')
    WHEN 'pairing' THEN answer IN ('sweet', 'savoury', 'just_coffee')
    ELSE false
  END
);

-- ---------------------------------------------------------------------------
-- 2. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, DELETE ON taste_answers TO loyalty_service;
