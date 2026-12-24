import { FreeFromGrid, LeafList } from "./ProductInfo";

// The product page's information tabs (Description, Benefits, Ingredients, How to Use, Shipping, FAQ).
// Shared by the storefront product page and the admin live preview.
export function infoSections(product) {
  const prose = (paras) => (
    <div className="flex flex-col gap-3.5 text-base leading-relaxed">
      {paras.map((p) => (
        <p key={p}>{p}</p>
      ))}
    </div>
  );
  const ing = product.ingredients;
  return [
    {
      id: "description",
      label: "Description",
      content: (
        <div className="flex flex-wrap gap-8">
          <div className="flex flex-[1_1_420px] flex-col gap-3.5">
            <h2 className="text-[22px]">About this therapy</h2>
            {prose(product.description)}
          </div>
          <div className="flex-[1_1_320px]">
            <FreeFromGrid flags={product.freeFrom} />
          </div>
        </div>
      ),
    },
    { id: "benefits", label: "Benefits", content: <LeafList items={product.benefits} /> },
    {
      id: "ingredients",
      label: "Ingredients",
      content: (
        <dl className="grid gap-5 sm:grid-cols-3">
          {[
            ["Powerful extracts", ing.extracts],
            ["Nourishing oils", ing.oils],
            ["Key support ingredients", ing.support],
          ]
            .filter(([, list]) => list?.length)
            .map(([title, list]) => (
              <div key={title} className="flex flex-col gap-2">
                <dt className="font-serif text-lg text-cocoa-900">{title}</dt>
                <dd className="text-[15px] leading-relaxed">{list.join(", ")}</dd>
              </div>
            ))}
        </dl>
      ),
    },
    {
      id: "how-to-use",
      label: "How to Use",
      content: (
        <ol className="flex flex-col gap-3 text-base leading-relaxed">
          {product.howToUse.map((step, i) => (
            <li key={step} className="flex gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gold-600 font-serif text-gold-700">{i + 1}</span>
              <span className="pt-1">{step}</span>
            </li>
          ))}
        </ol>
      ),
    },
    {
      id: "shipping",
      label: "Shipping & Payment",
      content: prose(["Shipped via Shiprocket within 24 hours. Shipping charges depend on your location and are shown at checkout.", "Pay online securely with UPI, cards, net banking or wallets via Razorpay.", "GST invoice included with every order."]),
    },
    product.faqs.length && {
      id: "faq",
      label: "FAQ",
      content: (
        <dl className="flex flex-col gap-4">
          {product.faqs.map((f) => (
            <div key={f.q}>
              <dt className="font-serif text-lg text-cocoa-900">{f.q}</dt>
              <dd className="text-[15px] leading-relaxed">{f.a}</dd>
            </div>
          ))}
        </dl>
      ),
    },
  ].filter(Boolean);
}
