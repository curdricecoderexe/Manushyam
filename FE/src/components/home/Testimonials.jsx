import { Link } from "react-router";
import { BadgeCheck, Quote } from "lucide-react";
import { SectionTitle } from "../ui/ornaments";
import { Skeleton, Star } from "../ui/primitives";
import { useQuery } from "../../lib/query";
import { cn } from "../../lib/cn";
import { TESTIMONIAL } from "../../data/content";

function Stars({ value }) {
  return (
    <span className="flex gap-[3px]" role="img" aria-label={`Rated ${value} out of 5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} filled={i < value} className="h-[18px] w-[18px]" />
      ))}
    </span>
  );
}

function Card({ review, featured = false }) {
  const initial = (review.authorName || "?").trim()[0]?.toUpperCase() ?? "?";
  return (
    <figure
      className={cn(
        "relative flex h-full flex-col gap-4 overflow-hidden rounded-xl border border-sand-400 bg-cream-50 p-6 shadow-[0_8px_24px_rgba(74,44,12,.06)]",
        featured && "mx-auto max-w-2xl items-center p-8 text-center sm:p-10",
      )}
    >
      <Quote aria-hidden="true" className={cn("pointer-events-none fill-current", featured ? "h-9 w-9 text-gold-600/60" : "absolute right-5 top-5 h-12 w-12 text-gold-600/15")} strokeWidth={0} />
      <Stars value={review.rating} />
      {review.title && <p className="font-serif text-lg leading-snug text-cocoa-900">{review.title}</p>}
      <blockquote className={cn("flex-1 text-ink-700", featured ? "font-serif text-[clamp(18px,1.7vw,22px)] leading-normal text-cocoa-900" : "line-clamp-6 text-[15px] leading-relaxed")}>
        {review.body}
      </blockquote>
      <figcaption className={cn("flex items-center gap-3 border-t border-sand-400 pt-4", featured ? "justify-center" : "w-full")}>
        <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brown-700 font-serif text-lg text-white">
          {initial}
        </span>
        <span className="flex min-w-0 flex-col text-left">
          <span className="text-sm font-semibold uppercase tracking-[0.14em] text-cocoa-900">{review.authorName}</span>
          <span className="flex items-center gap-1 text-[13px] text-leaf-800">
            <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" /> Verified buyer
            {review.product && (
              <>
                <span className="text-ink-500" aria-hidden="true">
                  ·
                </span>
                <Link to={`/solutions/${review.product.slug}`} className="truncate text-gold-700 hover:text-gold-600">
                  {review.product.name}
                </Link>
              </>
            )}
          </span>
        </span>
      </figcaption>
    </figure>
  );
}

// Home: approved 4–5 star customer reviews (admins approve each one first). Before any are approved, the brand quote.
export function Testimonials() {
  const { data, isLoading } = useQuery("/api/reviews/highlights?limit=6");
  const reviews = data?.reviews ?? [];
  return (
    <section aria-labelledby="testimonials-title" className="bg-cream-200/60 py-20">
      <div className="container-page">
        <SectionTitle subtitle="Real words from verified buyers of our Ayurvedic therapies." className="mb-10">
          <span id="testimonials-title">Loved by Our Customers</span>
        </SectionTitle>
        {isLoading && !data ? (
          <div className="grid gap-6 md:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className={cn("h-64 rounded-xl", i > 0 && "max-md:hidden")} />
            ))}
          </div>
        ) : reviews.length === 0 ? (
          <Card featured review={{ rating: 5, body: TESTIMONIAL.quote, authorName: TESTIMONIAL.name }} />
        ) : reviews.length === 1 ? (
          <Card featured review={reviews[0]} />
        ) : (
          // Phones: a swipeable row; tablets and up: a grid.
          <ul className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-2 md:gap-6 md:overflow-visible md:px-0 lg:grid-cols-3">
            {reviews.map((r) => (
              <li key={r.id} className="w-[85%] shrink-0 snap-center md:w-auto">
                <Card review={r} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
