# LastPlate UI Design Principles

> *"To design is much more than simply to assemble, to order, or even to edit; it is to add value and meaning, to illuminate, to simplify, to clarify, to modify, to dignify, to dramatize, to persuade, and perhaps even to amuse."* — Paul Rand

LastPlate's interface is guided by Joshua Porter's *Principles of User Interface Design*. Use this checklist when modifying `public/`.

| Principle | How LastPlate Applies It |
|---|---|
| **Clarity is job #1** | One clear value proposition above the fold, plain-language copy, predictable outcomes before clicking. |
| **Interfaces exist to enable interaction** | Every control helps shoppers rescue food or merchants move surplus quickly; no decorative chrome for its own sake. |
| **Conserve attention at all costs** | No pulsing announcement banners or competing overlays; listing cards show only decision-essential facts. |
| **Keep users in control** | Surface live status (`#results-status` showing active filters/sort), never wipe focus/scroll on timer ticks, and state causation inline before errors happen. |
| **Direct manipulation is best** | Click a card to inspect and reserve directly; click `♡` to toggle alerts; click quantity `−`/`+` to see total update instantly. |
| **One primary action per screen** | Discovery → pick a bundle. Listing drawer → **Reserve for pickup**. Merchant form → **Publish find**. Pass → **Show code at counter**. |
| **Keep secondary actions secondary** | Share and Drop Alert live as quiet links *below* checkout in the drawer rather than competing on top of card photos or above the CTA. |
| **Provide a natural next step** | Pickup confirmation leads to **View my pickup passes** or **Back to menu**; zero states offer **Clear filters** or **Browse all finds**. |
| **Appearance follows behavior** | Buttons look like buttons, links look like links, disabled states look disabled; crisp `:focus-visible` states everywhere. |
| **Consistency matters** | Order status pills use the same semantic labels (`Reserved`, `Paid`, `Ready for pickup`, `Picked up`, `Cancelled`, `Expired`) across buyer passes and the Merchant Console. |
| **Strong visual hierarchies work best** | Cards always scan top-to-bottom: Photo → Shop & rating → Title & price → Pickup window & stock. |
| **Smart organization reduces cognitive load** | Related metadata is grouped (pickup window + stock; ingredients + allergens; quantity + total price). |
| **Highlight, don't determine, with color** | Urgency (`Only 2 left`) and order statuses always pair clear text/icons with color — never color alone. |
| **Progressive disclosure** | Full descriptions, ingredients/allergens, CO₂ impact, share, and alert toggles live inside the drawer instead of crowding every card. |
| **Help people inline** | Contextual notes sit right beside inputs (AI draft helper, allergy safety disclosure, postal code hint). |
| **Design the zero state** | Empty tabs and filtered-out results explain *why* nothing appears and give a single action to recover. |
| **Great design is invisible** | Quiet warm paper palette (`#f7f6f1` / `#fffefa`), restrained motion (`prefers-reduced-motion` honored), zero distractions. |
| **Build on other design disciplines** | Editorial typography (`Newsreader` + `Plus Jakarta Sans`), concise copywriting, and clear signage hierarchy inspired by neighborhood bakeries. |
| **Interfaces exist to be used** | Optimize for fast one-handed mobile pickup, readable counter passes, and 30-second end-of-day merchant posting. |

---

# LastPlate Product Design Principles

> *"The details are not the details. They make the design."* — Charles Eames

Use these product principles alongside the UI rubric above when deciding **what to build, what to cut, and what counts as shippable**.

| Principle | What It Means for LastPlate |
|---|---|
| **Usefulness is job #1** | Every release must measurably help a shopper rescue a meal before closing or a merchant turn closing-hour waste into cash. |
| **The experience is the product** | Discovery, honest dietary/allergen info, pickup-code verification, the chime at the counter, and the food inside the bag are *one* product. |
| **Solve existing problems** | Local shops already discount/throw away unsold food at closing; shoppers already hunt for affordable dinners. Make that hand-off faster and clearer. |
| **Look for investment & real artifacts** | Watch for real counter artifacts (chalkboard "50% off after 6 pm" signs, WhatsApp broadcasts, sticky notes) and turn *those* into simple features. |
| **Fit and finish matter / The last 10%** | Broken images, guessed allergen labels, inconsistent status pills, or stale counts kill trust immediately. Polish the core path before adding scope. |
| **Release a smaller, better product** | Say *no* to features that add friction to browsing or 30-second posting. Every extra control is a tax on attention. |
| **Know your real competitors** | Not just other food-rescue apps — also **the shop's trash bin, closing-time sticker gun, Instagram Stories, and WhatsApp group chats**. |
| **Actual vs. desired use** | Instrument and watch what buyers and cashiers *actually* do (e.g., typing codes vs. scanning QR; re-ordering vs. browsing). |
| **Personal value precedes social value** | Saving $10 on a fresh sourdough bag matters *before* sharing an eco-impact badge. Keep sharing secondary. |
| **Users aren't product designers** | Treat complaints as true signals of friction, then design the simplest root fix rather than bolting on every requested toggle. |
| **Focused on a single problem** | Win neighborhood closing-time pickups (fast, local, same-day) before expanding into groceries, delivery, or social feeds. |
| **Positioning & PMF** | Position around something everyone already understands (*"closing-time bakery bags, half off, walk in before 7 pm"*). PMF is when regulars tell friends and shops tell neighboring shops. |

