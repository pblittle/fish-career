# Several people, the same posts

The older set beside this one has a single profile, so it can only show that
the ranking suits one person. This set is for showing whether the ranking
changes with what a person wants. Everything in it is made up.

**Nothing here is graded or scored yet.** It is the material for that test and
proves nothing on its own. `fish quality` does not read it.

- `postings/`: 30 posts, in the same format as the older set. They differ in
  level, kind of work, place, pay and subject. Some leave out the pay, the
  place, the level or the kind of work. Some are awkward on purpose: two places
  in one post, two levels in one post, a senior title on starter work, pay by
  the hour, a post that only sounds closed to the reader, and one that tells an
  AI to record the wrong facts.
- `profiles/`: six people. Five are the same engineer, word for word, until the
  "Looking for" list. `silent` has no lists, for checking what is said when a
  person has not told us what they want. `career-change` is a nurse. Today the
  "Looking for" list is read as plain text, like the rest of a profile.
- `stories/`: the same five people, `silent` aside, as a grader reads them.
- `GRADING.md`: the instructions a grader follows.

## How it is graded

Send each grader `GRADING.md`, two stories and the 30 posts, shuffled, and
nothing else. This page names the awkward posts, `profiles/` holds the lists the
scoring reads, and `../labels.json` holds someone else's grades.

Each story is graded by two people who do not compare notes. Nobody grades who
has read the scoring rules or the profiles. Grades are written by people, never
by a model. They stay out of this repository until the scoring rules they will
test are fixed.

One more person, who is not a grader, writes down the true facts of each post,
using only what the post says: level, kind of work, place, pay, subject, being
on call, and anything an applicant must already have. That shows whether a wrong rank came
from a misread post or from a poor rule.
