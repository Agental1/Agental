# Answer library (scripted answers)

Round 13, group 2. The founder edits this file. Each entry is one approved answer that the
assistant in Messages (talent) and the n8n email workflow (talent and casting) give word for
word, before paying for a model. The router (`src/lib/answers/router.ts`, `docs/ASSISTANT.md`)
picks an entry when a question is close enough to its triggers; otherwise the AI answers, with
the closest entry as approved reference text, or the Agental team takes over.

After editing, run `pnpm exec tsx tools/answers/build.mts` (it writes
`src/domain/answers.generated.ts`) and commit both files. A test fails when the generated file is
stale, when an entry uses an unknown token or link, or when a figure is typed in the text.

## Format

Entries are the `## <id>` headings after the line `# Entries`. The id is lowercase words joined
by hyphens, starting with the audience (`talent-...`, `casting-...`). Under each heading, one
fenced block opened with three backticks and the word `answer`, holding these fields:

```text
audience: talent            talent or casting
tone: warm                  optional; warm for talent, formal for casting
triggers:                   bullets: example questions and key phrases, English and French
- how many searches do I have left
- combien de recherches il me reste
answer: The approved English text, with tokens.
answer.fr: Optional approved French text (also .es, .zh, .it, .pt, .ja, .ko).
link: dashboard             optional; a page key or a public path such as /talents/faq
```

A long answer may continue on the next lines, indented by two spaces.

Tokens, filled from code for the person asking: `{name}` (stage first name), `{agentName}`,
`{planName}`, `{searchesLeft}`, `{searchesLimit}`, `{resetDate}`, `{profilePercent}`, and
`{commission}` (the base commission from `src/domain/pricing.ts`). Every token except
`{commission}` needs one person's data, so the email route (no person) skips entries that use
them. A token the app cannot fill for that person sends the question to the AI instead.

Page keys for `link`: `dashboard`, `profile`, `applications`, `reelSelfTape`, `website`,
`subscription`, `settings`, `messages` (signed-in talent pages). Casting entries use public
paths (`/casting/...`).

Rules for every answer (`docs/DECISIONS.md`, `docs/LEGAL_COPY.md`):

- No figure in the text: prices, commissions and allowances only through tokens.
- The licensed partner agency is in the future tense: it is not in place yet.
- Payments are not open during the beta.
- Never promise a role, a callback, a booking or income.
- American English, no em dashes, no sentence opening with a negation. French talent answers use
  "tu", French casting answers use "vous".
- Contracts, money owed, refunds, legal questions, complaints and safety never get a script: the
  router hands them to the team first.

# Entries

## talent-what-is-agental

```answer
audience: talent
tone: warm
triggers:
- what is agental
- what does agental do
- how does agental work
- tell me about agental
- what is this app
- c'est quoi agental
- qu'est-ce que agental
- comment fonctionne agental
answer: Agental helps performers find roles that fit them. You build your profile, AI searches look
  for casting roles that may suit you, and the Agental team reviews every application before
  anything is sent. In the US, a licensed partner agency will hold representation once it is in
  place. Agental is in beta for now.
answer.fr: Agental aide les artistes à trouver des rôles qui leur correspondent. Tu construis ton
  profil, des recherches IA trouvent des rôles de casting qui peuvent te convenir, et l'équipe
  Agental relit chaque candidature avant tout envoi. Aux États-Unis, une agence partenaire agréée
  détiendra la représentation une fois en place. Agental est en bêta pour le moment.
link: /talents/comment-ca-marche
```

## talent-searches-left

```answer
audience: talent
tone: warm
triggers:
- how many searches do I have left
- searches left
- how many searches remaining
- how many AI searches can I run
- my search allowance
- combien de recherches il me reste
- recherches restantes
- combien de recherches
answer: You have {searchesLeft} of {searchesLimit} AI role searches left on your {planName} plan.
  You can follow them on your dashboard.
answer.fr: Il te reste {searchesLeft} recherches IA sur {searchesLimit} avec ton plan {planName}.
  Tu peux les suivre sur ton tableau de bord.
link: dashboard
```

## talent-when-search-runs

```answer
audience: talent
tone: warm
triggers:
- when does a search run
- when will my search start
- when does the search happen
- when do searches run
- how often do searches run
- when will I get roles
- quand est-ce que la recherche se lance
- quand ma recherche va démarrer
- quand les recherches se lancent
answer: Your first AI role search starts on its own once your profile is complete. After that you
  can start a search from your dashboard, and some searches run on their own, a few hours apart,
  within your plan's allowance. Roles found show up in Applications.
answer.fr: Ta première recherche IA démarre toute seule dès que ton profil est complet. Ensuite, tu
  peux lancer une recherche depuis ton tableau de bord, et certaines se lancent seules, à quelques
  heures d'intervalle, dans la limite de ton plan. Les rôles trouvés apparaissent dans
  Candidatures.
link: applications
```

## talent-accept-decline

```answer
audience: talent
tone: warm
triggers:
- how do I accept a role
- how do I decline a role
- accept or decline a role
- I don't want this role
- refuse a role
- how do I say yes to a role
- accepter un rôle
- refuser un rôle
- comment accepter ou refuser un rôle
answer: Open Applications and pick the role. Accept opens the response form, and Submit sends your
  response to the Agental team's review: nothing is sent to a casting site. Decline removes the
  role from your list. Nothing is sent without your approval.
answer.fr: Ouvre Candidatures et choisis le rôle. Accepter ouvre le formulaire de réponse, et
  Envoyer transmet ta réponse à l'équipe Agental pour relecture : rien n'est envoyé à un site de
  casting. Refuser retire le rôle de ta liste. Rien n'est envoyé sans ton accord.
link: applications
```

## talent-talk-to-human

```answer
audience: talent
tone: warm
triggers:
- talk to a human
- speak to a person
- contact the team
- how do I reach support
- I want a real person
- parler à un humain
- contacter l'équipe
- parler à quelqu'un
answer: I've passed your message to the Agental team. A person will reply here in Messages.
answer.fr: J'ai transmis ton message à l'équipe Agental. Une personne te répondra ici, dans
  Messages.
link: messages
```

## casting-post-a-role

```answer
audience: casting
tone: formal
triggers:
- how do I post a role
- post a casting call
- create a project
- add a role
- publish a casting
- how do I submit a brief
- publier un rôle
- créer un projet
- comment poster une annonce de casting
answer: From your Agental Casting space, start a new project. An assistant asks about the role
  (character, age range, language or accent, shooting window) and structures your brief. You
  check a preview before launching, then validate the shortlist it produces.
answer.fr: Depuis votre espace Agental Casting, créez un nouveau projet. Un assistant vous pose
  des questions sur le rôle (personnage, tranche d'âge, langue ou accent, période de tournage) et
  structure votre brief. Vous vérifiez un aperçu avant le lancement, puis vous validez la
  shortlist proposée.
link: /casting/comment-ca-marche
```

## casting-how-matching-works

```answer
audience: casting
tone: formal
triggers:
- how does matching work
- how are profiles ranked
- how does the scoring work
- how do you select talent
- how is the shortlist made
- comment fonctionne le matching
- comment les profils sont classés
- comment fonctionne le score
answer: Profiles are reviewed in several passes. The first applies your strict criteria, such as
  language, age, mobility and availability. The next compares each profile with the role and
  gives it a score with a readable reason. Only profiles above your relevance threshold reach
  you, and the same scoring applies whatever the source.
answer.fr: Les profils sont examinés en plusieurs passes. La première applique vos critères
  stricts, comme la langue, l'âge, la mobilité et la disponibilité. La suivante compare chaque
  profil au rôle et lui attribue un score accompagné d'une justification lisible. Seuls les
  profils au-dessus de votre seuil de pertinence vous parviennent, et le même calcul s'applique
  quelle que soit la provenance.
link: /casting/comment-ca-marche
```

## casting-pricing-beta

```answer
audience: casting
tone: formal
triggers:
- how much does agental casting cost
- what is the pricing
- casting plans and prices
- is it free during the beta
- do I need a credit card
- quel est le prix
- combien ça coûte
- tarifs casting
answer: Agental Casting is in beta and payments are not open yet, so no plan is charged during
  the beta. The plans are listed on the pricing page, and the free plan needs no credit card.
answer.fr: Agental Casting est en bêta et les paiements ne sont pas encore ouverts : aucun plan
  n'est facturé pendant la bêta. Les plans figurent sur la page des tarifs, et le plan gratuit
  ne demande pas de carte bancaire.
link: /casting/tarifs
```
