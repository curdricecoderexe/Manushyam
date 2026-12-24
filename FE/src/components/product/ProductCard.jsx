import { Link } from "react-router";
import { cn, formatPaise } from "../../lib/cn";
import { AUDIENCE_LABELS } from "../../data/content";
import { Skeleton, Star } from "../ui/primitives";
import { AddToCartButton } from "./AddToCartButton";
import { WishlistButton } from "./WishlistButton";
import { responsiveImage } from "../../lib/images";

function CardBadge({ children }) {
  return (
    <span className="absolute left-3 top-3 rounded-sm border border-sand-500 bg-cream-50 px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-cocoa-900">
      {children}
    </span>
  );
}

function CardImage({ product, aspect, eager }) {
  return (
    <Link to={`/solutions/${product.slug}`} className={cn("relative block overflow-hidden bg-[#F4EADB]", aspect)} tabIndex={-1} aria-hidden="true">
      {product.image && (
        <img
          {...responsiveImage(product.image.url, "card", "(min-width: 1024px) 25vw, (min-width: 640px) 50vw, 100vw")}
          alt=""
          loading={eager ? "eager" : "lazy"}
          className="h-full w-full object-cover transition-transform duration-500 ease-brand group-hover/card:scale-[1.03]"
        />
      )}
      {product.badges?.[0] && <CardBadge>{product.badges[0]}</CardBadge>}
    </Link>
  );
}

// Listing card (Solutions page): audience label, description, rating line, price + Add to Cart row.
// `compact` is the centred card used on Home and in "You May Also Like".
export function ProductCard({ product, variant = "listing", rating, eager = false, as: Comp = "article" }) {
  const audience = AUDIENCE_LABELS[product.audience] + (product.type === "combo" ? " · Combo" : "");
  const base = "group/card flex h-full flex-col overflow-hidden rounded-lg border border-sand-400 bg-cream-50 shadow-sm transition-[transform,border-color] duration-200 ease-brand hover:-translate-y-0.5 hover:border-gold-500";

  if (variant === "compact") {
    return (
      <Comp className={cn(base, "bg-white")}>
        <CardImage product={product} aspect="aspect-[4/5] sm:aspect-[4/3]" eager={eager} />
        <div className="flex flex-1 flex-col items-center gap-2 px-3 pb-4 pt-3.5 text-center sm:px-4 sm:pb-5 sm:pt-4">
          <h3 className="text-[17px] leading-snug sm:text-lg">
            <Link to={`/solutions/${product.slug}`} className="text-cocoa-900 hover:text-gold-700">
              {product.name}
            </Link>
          </h3>
          <span className="mt-auto font-serif text-lg font-bold text-cocoa-900">{formatPaise(product.price)}</span>
          <AddToCartButton product={product} className="mt-1 min-h-[44px] w-full rounded-full px-6 text-[15px] sm:w-auto sm:rounded-md" />
        </div>
      </Comp>
    );
  }

  return (
    <Comp className={cn(base, "relative")}>
      <CardImage product={product} aspect="aspect-[1/1.05]" eager={eager} />
      <WishlistButton slug={product.slug} name={product.name} className="absolute right-3 top-3" />
      <div className="flex flex-1 flex-col gap-1.5 px-3 pb-3.5 pt-3 sm:gap-2 sm:px-[18px] sm:pb-[22px] sm:pt-4">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-gold-700 sm:text-xs">{audience}</span>
        <h3 className="text-[15px] leading-snug sm:text-[19px]">
          <Link to={`/solutions/${product.slug}`} className="text-cocoa-900 hover:text-gold-700">
            {product.name}
          </Link>
        </h3>
        <p className="hidden text-sm leading-normal text-ink-500 sm:block">{product.summary}</p>
        {rating && (
          <span className="flex items-center gap-1.5 text-[12px] text-ink-700 sm:text-[13px]">
            <Star className="h-3.5 w-3.5" />
            {rating.value} <span className="hidden sm:inline">{rating.source}</span>
          </span>
        )}
        <div className="mt-auto flex flex-col items-stretch gap-2 pt-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:pt-2.5">
          <span className="font-serif text-[18px] font-bold text-cocoa-900 sm:text-[21px]">{formatPaise(product.price)}</span>
          <AddToCartButton product={product} showIcon className="min-h-[42px] w-full rounded-full px-3 text-[14px] sm:w-auto sm:rounded-md sm:px-[18px] sm:text-[15px]" />
        </div>
      </div>
    </Comp>
  );
}

export function ProductCardSkeleton() {
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-sand-400 bg-cream-50" aria-hidden="true">
      <Skeleton className="aspect-[1/1.05] rounded-none" />
      <div className="flex flex-col gap-3 p-[18px]">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="mt-3 h-11 w-full" />
      </div>
    </div>
  );
}

// `rail`: on phones the cards sit in a horizontal swipe row with the next card peeking in.
export function ProductGrid({ products, loading, skeletons = 4, rating, variant, className, rail = false }) {
  const item = rail ? "w-[72%] max-w-[300px] shrink-0 sm:w-auto sm:max-w-none" : undefined;
  return (
    <ul
      className={cn(
        rail
          ? "snap-rail -mx-4 flex scroll-px-4 gap-4 overflow-x-auto px-4 pb-3 sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-6 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-[repeat(auto-fill,minmax(250px,1fr))]"
          : "grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-[repeat(auto-fill,minmax(250px,1fr))]",
        className
      )}
      aria-busy={loading || undefined}
    >
      {loading
        ? Array.from({ length: skeletons }, (_, i) => (
            <li key={i} className={item}>
              <ProductCardSkeleton />
            </li>
          ))
        : products.map((p, i) => (
            <li key={p.id ?? p.slug} className={item}>
              <ProductCard product={p} rating={rating} variant={variant} eager={i < 2} as="article" />
            </li>
          ))}
    </ul>
  );
}
