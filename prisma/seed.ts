import { PrismaClient, Role } from '@prisma/client';
import * as argon2 from 'argon2';
import { randomBytes } from 'crypto';
import { isbn13CheckDigit } from '../src/common/util/isbn';

const prisma = new PrismaClient();

// [title, authors, categories, publisher, year, pages, priceCents, description]
type Row = [string, string[], string[], string, number, number, number, string];

const BOOKS: Row[] = [
  [
    'Pride and Prejudice',
    ['Jane Austen'],
    ['Classics', 'Romance'],
    'Penguin Classics',
    1813,
    432,
    899,
    'Elizabeth Bennet navigates manners, marriage and misjudgement in Regency England.',
  ],
  [
    'Emma',
    ['Jane Austen'],
    ['Classics', 'Romance'],
    'Penguin Classics',
    1815,
    474,
    949,
    'A well-meaning matchmaker learns that she understands others better than herself.',
  ],
  [
    '1984',
    ['George Orwell'],
    ['Classics', 'Science Fiction'],
    'Secker & Warburg',
    1949,
    328,
    999,
    'A chilling portrait of a totalitarian state that watches and rewrites everything.',
  ],
  [
    'Animal Farm',
    ['George Orwell'],
    ['Classics', 'Fiction'],
    'Secker & Warburg',
    1945,
    112,
    799,
    'A farmyard revolution curdles into tyranny in this short political fable.',
  ],
  [
    'To Kill a Mockingbird',
    ['Harper Lee'],
    ['Classics', 'Fiction'],
    'J. B. Lippincott',
    1960,
    336,
    1099,
    'A lawyer defends an innocent man while his daughter learns about prejudice.',
  ],
  [
    'The Great Gatsby',
    ['F. Scott Fitzgerald'],
    ['Classics', 'Fiction'],
    'Scribner',
    1925,
    180,
    899,
    'Jazz Age excess and longing on Long Island, seen through Nick Carraway.',
  ],
  [
    'Moby-Dick',
    ['Herman Melville'],
    ['Classics', 'Adventure'],
    'Harper & Brothers',
    1851,
    635,
    1299,
    'Captain Ahab pursues the white whale in an epic of obsession.',
  ],
  [
    'Jane Eyre',
    ['Charlotte Bronte'],
    ['Classics', 'Romance'],
    'Smith, Elder & Co.',
    1847,
    507,
    949,
    'An orphaned governess finds love and secrets at Thornfield Hall.',
  ],
  [
    'Wuthering Heights',
    ['Emily Bronte'],
    ['Classics', 'Romance'],
    'Thomas Cautley Newby',
    1847,
    416,
    899,
    'A stormy tale of passion and revenge on the Yorkshire moors.',
  ],
  [
    'Frankenstein',
    ['Mary Shelley'],
    ['Classics', 'Science Fiction', 'Horror'],
    'Lackington',
    1818,
    280,
    849,
    'A scientist creates life and is destroyed by what he has made.',
  ],
  [
    'Dracula',
    ['Bram Stoker'],
    ['Classics', 'Horror'],
    'Archibald Constable',
    1897,
    418,
    899,
    'Count Dracula comes to England and a band of allies rises to stop him.',
  ],
  [
    'The Hobbit',
    ['J. R. R. Tolkien'],
    ['Fantasy', 'Adventure'],
    'George Allen & Unwin',
    1937,
    310,
    1199,
    'Bilbo Baggins joins a company of dwarves to reclaim a stolen mountain kingdom.',
  ],
  [
    'The Fellowship of the Ring',
    ['J. R. R. Tolkien'],
    ['Fantasy', 'Adventure'],
    'George Allen & Unwin',
    1954,
    423,
    1399,
    'Frodo sets out to destroy the One Ring in the first volume of the saga.',
  ],
  [
    'The Two Towers',
    ['J. R. R. Tolkien'],
    ['Fantasy', 'Adventure'],
    'George Allen & Unwin',
    1954,
    352,
    1399,
    'The Fellowship is broken and war comes to Rohan.',
  ],
  [
    'The Return of the King',
    ['J. R. R. Tolkien'],
    ['Fantasy', 'Adventure'],
    'George Allen & Unwin',
    1955,
    416,
    1399,
    'The final struggle for Middle-earth and the Ring.',
  ],
  [
    "Harry Potter and the Philosopher's Stone",
    ['J. K. Rowling'],
    ['Fantasy', 'Young Adult'],
    'Bloomsbury',
    1997,
    223,
    1099,
    'A boy discovers he is a wizard and starts at Hogwarts.',
  ],
  [
    'Harry Potter and the Chamber of Secrets',
    ['J. K. Rowling'],
    ['Fantasy', 'Young Adult'],
    'Bloomsbury',
    1998,
    251,
    1099,
    "A hidden chamber and a monster threaten Hogwarts in Harry's second year.",
  ],
  [
    'A Game of Thrones',
    ['George R. R. Martin'],
    ['Fantasy'],
    'Bantam Spectra',
    1996,
    694,
    1499,
    'Noble houses fight for the Iron Throne as winter approaches.',
  ],
  [
    'The Name of the Wind',
    ['Patrick Rothfuss'],
    ['Fantasy'],
    'DAW Books',
    2007,
    662,
    1399,
    'Kvothe recounts his rise from street orphan to legendary figure.',
  ],
  [
    'Dune',
    ['Frank Herbert'],
    ['Science Fiction'],
    'Chilton Books',
    1965,
    412,
    1299,
    'Paul Atreides inherits the desert planet Arrakis and its precious spice.',
  ],
  [
    'Foundation',
    ['Isaac Asimov'],
    ['Science Fiction'],
    'Gnome Press',
    1951,
    255,
    999,
    'A mathematician tries to shorten the dark age after a galactic empire falls.',
  ],
  [
    'I, Robot',
    ['Isaac Asimov'],
    ['Science Fiction'],
    'Gnome Press',
    1950,
    253,
    949,
    'Linked stories exploring the Three Laws of Robotics.',
  ],
  [
    "The Hitchhiker's Guide to the Galaxy",
    ['Douglas Adams'],
    ['Science Fiction', 'Humor'],
    'Pan Books',
    1979,
    224,
    899,
    "Arthur Dent escapes Earth's demolition and tours the galaxy with a towel.",
  ],
  [
    'Neuromancer',
    ['William Gibson'],
    ['Science Fiction'],
    'Ace',
    1984,
    271,
    1099,
    'A washed-up hacker is pulled into a heist that defines cyberpunk.',
  ],
  [
    'Brave New World',
    ['Aldous Huxley'],
    ['Classics', 'Science Fiction'],
    'Chatto & Windus',
    1932,
    288,
    999,
    'An engineered society trades freedom for comfort and stability.',
  ],
  [
    'Fahrenheit 451',
    ['Ray Bradbury'],
    ['Classics', 'Science Fiction'],
    'Ballantine Books',
    1953,
    249,
    949,
    'A fireman whose job is burning books begins to question his work.',
  ],
  [
    'The Catcher in the Rye',
    ['J. D. Salinger'],
    ['Classics', 'Fiction'],
    'Little, Brown',
    1951,
    277,
    999,
    'Holden Caulfield drifts through New York after leaving prep school.',
  ],
  [
    'The Da Vinci Code',
    ['Dan Brown'],
    ['Thriller', 'Mystery'],
    'Doubleday',
    2003,
    454,
    1199,
    'A symbologist chases a trail of clues across Europe.',
  ],
  [
    'Gone Girl',
    ['Gillian Flynn'],
    ['Thriller', 'Mystery'],
    'Crown',
    2012,
    432,
    1199,
    'A wife vanishes and her husband becomes the prime suspect.',
  ],
  [
    'The Girl with the Dragon Tattoo',
    ['Stieg Larsson'],
    ['Thriller', 'Mystery'],
    'Norstedts',
    2005,
    465,
    1199,
    'A journalist and a hacker investigate a decades-old disappearance.',
  ],
  [
    'Murder on the Orient Express',
    ['Agatha Christie'],
    ['Mystery', 'Classics'],
    'Collins Crime Club',
    1934,
    256,
    899,
    'Hercule Poirot solves a murder aboard a snowbound train.',
  ],
  [
    'And Then There Were None',
    ['Agatha Christie'],
    ['Mystery', 'Classics'],
    'Collins Crime Club',
    1939,
    272,
    899,
    'Ten strangers on an island are killed one by one.',
  ],
  [
    'The Hound of the Baskervilles',
    ['Arthur Conan Doyle'],
    ['Mystery', 'Classics'],
    'George Newnes',
    1902,
    256,
    799,
    'Sherlock Holmes investigates a spectral hound on the moors.',
  ],
  [
    'The Silence of the Lambs',
    ['Thomas Harris'],
    ['Thriller', 'Horror'],
    "St. Martin's Press",
    1988,
    367,
    1099,
    'An FBI trainee consults Hannibal Lecter to catch a serial killer.',
  ],
  [
    'The Shining',
    ['Stephen King'],
    ['Horror'],
    'Doubleday',
    1977,
    447,
    1199,
    'A winter caretaker and his family unravel in an isolated hotel.',
  ],
  [
    'It',
    ['Stephen King'],
    ['Horror'],
    'Viking',
    1986,
    1138,
    1599,
    'Seven friends confront a shape-shifting evil in their hometown.',
  ],
  [
    'Sapiens: A Brief History of Humankind',
    ['Yuval Noah Harari'],
    ['History', 'Non-Fiction'],
    'Harvill Secker',
    2011,
    443,
    1799,
    'A sweeping account of how Homo sapiens came to dominate the planet.',
  ],
  [
    'Educated',
    ['Tara Westover'],
    ['Biography', 'Non-Fiction'],
    'Random House',
    2018,
    352,
    1699,
    'A memoir of leaving a survivalist family and earning a PhD.',
  ],
  [
    'The Diary of a Young Girl',
    ['Anne Frank'],
    ['Biography', 'History'],
    'Contact Publishing',
    1947,
    283,
    999,
    "A teenager's diary written while hiding from the Nazis in Amsterdam.",
  ],
  [
    'Becoming',
    ['Michelle Obama'],
    ['Biography', 'Non-Fiction'],
    'Crown',
    2018,
    448,
    1899,
    'The former First Lady reflects on her life and career.',
  ],
  [
    'A Brief History of Time',
    ['Stephen Hawking'],
    ['Science', 'Non-Fiction'],
    'Bantam Books',
    1988,
    212,
    1199,
    'An accessible tour of cosmology from the Big Bang to black holes.',
  ],
  [
    'Cosmos',
    ['Carl Sagan'],
    ['Science', 'Non-Fiction'],
    'Random House',
    1980,
    365,
    1399,
    'A personal voyage through the universe and our place in it.',
  ],
  [
    'The Selfish Gene',
    ['Richard Dawkins'],
    ['Science', 'Non-Fiction'],
    'Oxford University Press',
    1976,
    360,
    1499,
    'Evolution explained from the point of view of genes.',
  ],
  [
    'Clean Code',
    ['Robert C. Martin'],
    ['Technology', 'Non-Fiction'],
    'Prentice Hall',
    2008,
    464,
    3999,
    'A handbook of agile software craftsmanship.',
  ],
  [
    'The Pragmatic Programmer',
    ['Andrew Hunt', 'David Thomas'],
    ['Technology', 'Non-Fiction'],
    'Addison-Wesley',
    1999,
    352,
    4499,
    'Practical advice for becoming a better, more effective programmer.',
  ],
  [
    'Design Patterns',
    ['Erich Gamma', 'Richard Helm', 'Ralph Johnson', 'John Vlissides'],
    ['Technology', 'Non-Fiction'],
    'Addison-Wesley',
    1994,
    395,
    4999,
    'A catalogue of reusable object-oriented design solutions.',
  ],
  [
    'Atomic Habits',
    ['James Clear'],
    ['Self-Help', 'Non-Fiction'],
    'Avery',
    2018,
    320,
    1699,
    'Small changes that compound into remarkable results.',
  ],
  [
    'Thinking, Fast and Slow',
    ['Daniel Kahneman'],
    ['Psychology', 'Non-Fiction'],
    'Farrar, Straus and Giroux',
    2011,
    499,
    1599,
    'How two modes of thought shape our judgements and decisions.',
  ],
  [
    'The Alchemist',
    ['Paulo Coelho'],
    ['Fiction', 'Adventure'],
    'HarperOne',
    1988,
    208,
    1099,
    'A shepherd travels to Egypt in search of treasure and his destiny.',
  ],
  [
    'The Kite Runner',
    ['Khaled Hosseini'],
    ['Fiction'],
    'Riverhead Books',
    2003,
    371,
    1199,
    'A story of friendship, betrayal and redemption in Afghanistan.',
  ],
  [
    'Life of Pi',
    ['Yann Martel'],
    ['Fiction', 'Adventure'],
    'Knopf Canada',
    2001,
    319,
    1099,
    'A boy survives a shipwreck sharing a lifeboat with a Bengal tiger.',
  ],
  [
    'The Road',
    ['Cormac McCarthy'],
    ['Fiction', 'Science Fiction'],
    'Alfred A. Knopf',
    2006,
    287,
    1099,
    'A father and son walk through a burned America.',
  ],
  [
    'The Hunger Games',
    ['Suzanne Collins'],
    ['Young Adult', 'Science Fiction'],
    'Scholastic Press',
    2008,
    374,
    1099,
    'Katniss Everdeen volunteers to fight in a televised death match.',
  ],
  [
    'The Fault in Our Stars',
    ['John Green'],
    ['Young Adult', 'Romance'],
    'Dutton Books',
    2012,
    313,
    1099,
    'Two teenagers with cancer fall in love.',
  ],
  [
    'Good Omens',
    ['Terry Pratchett', 'Neil Gaiman'],
    ['Fantasy', 'Humor'],
    'Gollancz',
    1990,
    288,
    1199,
    'An angel and a demon try to stop the apocalypse they have grown fond of avoiding.',
  ],
  [
    'American Gods',
    ['Neil Gaiman'],
    ['Fantasy'],
    'William Morrow',
    2001,
    465,
    1299,
    'Old gods and new battle for the soul of America.',
  ],
];

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

// ISBNs are synthetic (978-1-9xxx-xxxx-C) but format- and checksum-valid.
const isbnFor = (i: number) => {
  const first12 = `978190${String(i + 1).padStart(6, '0')}`;
  return `${first12}${isbn13CheckDigit(first12)}`;
};

async function main() {
  const publishers = new Map<string, string>();
  for (const name of new Set(BOOKS.map((b) => b[3]))) {
    const p = await prisma.publisher.upsert({ where: { name }, update: {}, create: { name } });
    publishers.set(name, p.id);
  }
  const categories = new Map<string, string>();
  for (const name of new Set(BOOKS.flatMap((b) => b[2]))) {
    const c = await prisma.category.upsert({
      where: { slug: slug(name) },
      update: {},
      create: { name, slug: slug(name) },
    });
    categories.set(name, c.id);
  }
  const authors = new Map<string, string>();
  for (const name of new Set(BOOKS.flatMap((b) => b[1]))) {
    const existing = await prisma.author.findFirst({ where: { name } });
    const a = existing ?? (await prisma.author.create({ data: { name } }));
    authors.set(name, a.id);
  }

  for (const [
    i,
    [title, authorNames, cats, publisher, year, pages, price, description],
  ] of BOOKS.entries()) {
    const isbn = isbnFor(i);
    const data = {
      title,
      description,
      priceCents: price,
      publishedAt: new Date(Date.UTC(year, 0, 1)),
      pageCount: pages,
      stock: 5 + ((i * 7) % 40),
      publisherId: publishers.get(publisher)!,
    };
    await prisma.book.upsert({
      where: { isbn },
      update: {},
      create: {
        isbn,
        ...data,
        coverUrl: `https://covers.example.com/${isbn}.jpg`,
        authors: { create: authorNames.map((n) => ({ authorId: authors.get(n)! })) },
        categories: { create: cats.map((c) => ({ categoryId: categories.get(c)! })) },
      },
    });
  }

  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@bookstore.local').toLowerCase();
  const existingAdmin = await prisma.user.findUnique({ where: { email: adminEmail } });
  if (!existingAdmin) {
    const password = process.env.SEED_ADMIN_PASSWORD ?? randomBytes(12).toString('base64url');
    await prisma.user.create({
      data: {
        email: adminEmail,
        name: 'Store Admin',
        role: Role.ADMIN,
        passwordHash: await argon2.hash(password),
      },
    });
    if (!process.env.SEED_ADMIN_PASSWORD) {
      console.log(`Created admin ${adminEmail} with generated password: ${password}`);
    }
  }

  console.log(`Seed complete: ${BOOKS.length} books.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
