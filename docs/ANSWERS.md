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

## talent-plans

```answer
audience: talent
tone: warm
triggers:
- what's the difference between basic and pro
- what do the plans include
- which plan should I pick
- what is included in pro
- difference between premium and ultimate
- what do I get with a paid plan
- quelle est la différence entre basic et pro
- quels sont les plans
- quel plan choisir
answer: Basic covers your profile, headshots, reel and self-tapes, with a set number of AI role
  searches. Pro adds AI feedback on your self-tapes, faster answers and priority support. Premium
  adds more coaching, and Ultimate gives the most searches. Your commission goes down as you move
  up, and a plan never gives earlier access to roles.
answer.fr: Basic couvre ton profil, tes photos, ton reel et tes self-tapes, avec un nombre de
  recherches IA par période. Pro ajoute le retour IA sur tes self-tapes, des réponses plus rapides
  et un support prioritaire. Premium ajoute plus de coaching, et Ultimate offre le plus de
  recherches. Ta commission baisse quand tu montes de plan, et un plan ne donne jamais un accès
  anticipé aux rôles.
link: subscription
```

## talent-representation-commission

```answer
audience: talent
tone: warm
triggers:
- what commission does agental take
- what is the commission on bookings
- how much commission do you take
- do I have to pay to be represented
- is representation free
- is the representation free of charge
- quelle commission prend agental
- combien de commission sur les engagements
- la représentation est-elle gratuite
- dois-je payer pour être représenté
answer: Representation is free, with no sign-up fee and no membership fee. The base commission is
  {commission} of the gross fee, and it goes down as you move up the plans. You pay it only on
  bookings you get through Agental, and only once you have been paid. In the US, a licensed partner
  agency will hold representation and receive the commission once it is in place.
answer.fr: La représentation est gratuite, sans frais d'inscription ni d'adhésion. La commission de
  base est de {commission} du cachet brut, et elle baisse quand tu montes de plan. Tu ne la paies
  que sur les engagements obtenus grâce à Agental, et seulement une fois que tu as été payé. Aux
  États-Unis, une agence partenaire agréée détiendra la représentation et recevra la commission une
  fois en place.
link: /talents/faq
```

## talent-beta-payments

```answer
audience: talent
tone: warm
triggers:
- can I pay for pro now
- how do I pay for a plan
- is payment open
- can I subscribe now
- is billing available
- can I upgrade now
- puis-je payer le plan pro
- comment payer un abonnement
- les paiements sont-ils ouverts
answer: Agental is in beta, and payments are not open yet, so no plan can be paid for at the
  moment. You can read the representation agreement now and sign it once a licensed partner agency
  will be in place. Payments stay off until the company exists.
answer.fr: Agental est en bêta, et les paiements ne sont pas encore ouverts : aucun plan ne peut
  être payé pour le moment. Tu peux lire l'accord de représentation dès maintenant et le signer une
  fois qu'une agence partenaire agréée sera en place. Les paiements restent désactivés tant que la
  société n'existe pas.
link: subscription
```

## talent-limelight

```answer
audience: talent
tone: warm
triggers:
- what is limelight
- what's limelight
- how does limelight work
- limelight website
- do I need a website
- build me a portfolio website
- c'est quoi limelight
- qu'est-ce que limelight
- site portfolio
answer: Limelight by Agental builds a portfolio website for performers who do not have one yet. It
  is in beta, so setup is available by request, and the Agental team helps you publish. Payments are
  off during the beta.
answer.fr: Limelight by Agental crée un site portfolio pour les artistes qui n'en ont pas encore.
  Il est en bêta : la mise en place se fait sur demande, et l'équipe Agental t'aide à le publier.
  Les paiements sont désactivés pendant la bêta.
link: /talents/limelight
```

## talent-delete-account

```answer
audience: talent
tone: warm
triggers:
- how do I delete my account
- delete my account
- remove my account
- close my account
- comment supprimer mon compte
- supprimer mon compte
- fermer mon compte
answer: You can delete your account from Settings, which removes your profile, media and messages.
  Deleting one conversation in Messages hides it from your account at once, and we keep a hidden copy
  for moderation and legal reasons. If you want a copy of your data first, ask the team in Messages.
answer.fr: Tu peux supprimer ton compte depuis Paramètres, ce qui efface ton profil, tes médias et
  tes messages. Supprimer une conversation dans Messages la masque aussitôt de ton compte, et nous en
  gardons une copie cachée pour la modération et des raisons juridiques. Si tu veux une copie de tes
  données avant, demande-la à l'équipe dans Messages.
link: settings
```

## talent-profile-complete

```answer
audience: talent
tone: warm
triggers:
- how do I complete my profile
- what does a full profile mean
- what is the green button
- what does the green button do
- what makes my profile complete
- comment compléter mon profil
- à quoi sert le bouton vert
answer: Your profile is {profilePercent} complete. It is fully complete when every field marked with a
  star is filled in. Once it is complete and your email is verified, press the green button on your
  dashboard, and your agent starts looking for roles that fit you.
answer.fr: Ton profil est complet à {profilePercent}. Il est entièrement complet quand tous les
  champs marqués d'une étoile sont remplis. Une fois le profil complet et ton e-mail vérifié, appuie
  sur le bouton vert de ton tableau de bord : ton agent se met à chercher des rôles qui te
  correspondent.
link: dashboard
```

## talent-role-matching

```answer
audience: talent
tone: warm
triggers:
- how are roles found for me
- how do you find roles
- what does match score mean
- what is the match score
- how is the match calculated
- why does this role match me
- c'est quoi le score de match
- comment sont trouvés les rôles
- que veut dire le pourcentage de match
answer: Our agent compares each casting with your profile: your age, typology, languages, area and
  availability. Roles that fit come to Applications, and your dashboard shows your best matches so far
  with their match score. The match score shows how closely a role fits your profile, and the choice
  to accept or decline stays yours.
answer.fr: Notre agent compare chaque annonce à ton profil : ton âge, ta typologie, tes langues, ta
  zone et tes disponibilités. Les rôles qui te correspondent arrivent dans Candidatures, et ton
  tableau de bord affiche tes meilleurs résultats avec leur score de correspondance. Ce score indique
  à quel point un rôle colle à ton profil, et la décision d'accepter ou de refuser reste la tienne.
link: applications
```

## talent-who-submits

```answer
audience: talent
tone: warm
triggers:
- who sends my application
- who submits my application
- does agental send my application to a casting
- who sends my response to a role
- qui envoie ma candidature
- qui soumet ma réponse
- qui envoie ma réponse à un casting
answer: You press Submit yourself in Applications, once you have accepted a role and answered its
  questions with your videos. Your response then goes to the Agental team for review. Agental does
  not send it to a casting site.
answer.fr: Tu appuies toi-même sur Envoyer dans Candidatures, une fois le rôle accepté et tes
  réponses et vidéos ajoutées. Ta réponse part ensuite en relecture auprès de l'équipe Agental.
  Agental ne l'envoie pas à un site de casting.
link: applications
```

## talent-self-tape-help

```answer
audience: talent
tone: warm
triggers:
- how do I make a good self-tape
- self-tape tips
- help with my self-tape
- how to film a self-tape
- self-tape lighting and framing
- conseils pour un self-tape
- comment bien filmer un self-tape
- aide pour mon self-tape
answer: When a role asks for a self-tape, Self-tape Studio guides you on framing, lighting, sound and
  performance while you record. A vocal coach helps you with an accent when the role needs one. Record
  several versions, compare them, and keep the best one.
answer.fr: Quand un rôle demande un self-tape, le Self-tape Studio te guide sur le cadrage, la
  lumière, le son et le jeu pendant la prise. Un coach vocal t'aide avec un accent si le rôle en
  demande un. Enregistre plusieurs versions, compare-les et garde la meilleure.
link: reelSelfTape
```

## talent-agent-name

```answer
audience: talent
tone: warm
triggers:
- can I change my agent's name
- rename my agent
- how do I rename my ai agent
- what names can my agent have
- changer le nom de mon agent
- renommer mon agent
answer: Your AI agent can be called Samantha, Adrian, or a name you choose. A custom name can use
  letters, digits, spaces, dots, apostrophes and hyphens. To change it, use Rename on the Your searches
  board on your dashboard.
answer.fr: Ton agent IA peut s'appeler Samantha, Adrian, ou porter le prénom de ton choix. Un nom
  personnalisé accepte les lettres, les chiffres, les espaces, les points, les apostrophes et les
  tirets. Pour le changer, utilise Renommer dans le bloc Tes recherches, sur ton tableau de bord.
link: dashboard
```

## talent-verify-email

```answer
audience: talent
tone: warm
triggers:
- how do I verify my email
- I did not get the verification code
- where is my code
- resend the code
- email not verified
- why can't I start finding roles
- confirm my email address
- je n'ai pas reçu le code
- comment vérifier mon e-mail
- renvoyer le code
answer: Verify your email with the six-digit code sent from contact@agental.co. The code is valid for
  ten minutes, you can ask for a new one after sixty seconds, and it allows five attempts. Until your
  email is confirmed, the dashboard asks you to verify it before you can start finding roles.
  Accounts that sign in with Google skip this step.
answer.fr: Vérifie ton adresse avec le code à six chiffres envoyé depuis contact@agental.co. Il reste
  valable dix minutes, tu peux en demander un nouveau après soixante secondes, et il accepte cinq
  essais. Tant que ton e-mail n'est pas confirmé, le tableau de bord te demande de le vérifier avant
  de chercher des rôles. Les comptes ouverts avec Google passent cette étape.
link: dashboard
```

## talent-language

```answer
audience: talent
tone: warm
triggers:
- can I change the language
- is the site in french
- is it in english
- how do I switch language
- change the language
- langue du site
- peut-on changer de langue
- est-ce que le site est en français
- changer la langue
answer: Agental follows the language of the page you are on: English pages are in English, and French
  pages are in French. You can switch with the Language option.
answer.fr: Agental suit la langue de la page : les pages en anglais sont en anglais, et les pages en
  français sont en français. Tu peux changer avec l'option Langue.
```

## casting-who-performers

```answer
audience: casting
tone: formal
triggers:
- who are the performers
- who are the talents on agental
- what kind of profiles are on agental casting
- what talent is on the platform
- who is in the talent pool
- qui sont les artistes
- qui sont les talents
- quels profils trouve-t-on
answer: The performers on Agental Casting build their own profiles with headshots, credits, reels and
  self-tapes. Each profile shows its provenance, Agental or external, along with a score and the reasons
  behind it. The same scoring applies to every profile, whatever its source.
answer.fr: Les artistes présents sur Agental Casting créent eux-mêmes leur profil, avec photos,
  références, reels et self-tapes. Chaque profil indique sa provenance, Agental ou externe, ainsi qu'un
  score accompagné des raisons de son classement. Le même calcul s'applique à tous les profils, quelle
  que soit leur origine.
link: /casting/comment-ca-marche
```

## casting-email-replies

```answer
audience: casting
tone: formal
triggers:
- how are email replies handled
- who answers my emails
- are replies sent automatically
- is a person reading my emails
- do you reply to emails with a bot
- comment sont traitées les réponses par e-mail
- qui répond à mes e-mails
- une personne lit-elle mes e-mails
answer: Each reply to an email we receive is approved by a member of the Agental team before it goes
  out. This keeps a person in the loop on every reply sent to your address.
answer.fr: Chaque réponse à un e-mail que nous recevons est approuvée par un membre de l'équipe
  Agental avant d'être envoyée. Une personne reste ainsi dans la boucle pour chaque réponse adressée
  à votre adresse.
```
