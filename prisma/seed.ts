import { PrismaClient, Role, StockReason } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();

// [title, authors (;-separated), category, year, pages, publisher]
type Row = [string, string, string, number, number, string];
const BOOKS: Row[] = [
  ['Pride and Prejudice', 'Jane Austen', 'Classics', 1813, 432, 'Penguin Classics'],
  ['Emma', 'Jane Austen', 'Classics', 1815, 474, 'Penguin Classics'],
  ['Jane Eyre', 'Charlotte Brontë', 'Classics', 1847, 532, 'Penguin Classics'],
  ['Wuthering Heights', 'Emily Brontë', 'Classics', 1847, 416, 'Penguin Classics'],
  ['Great Expectations', 'Charles Dickens', 'Classics', 1861, 544, 'Penguin Classics'],
  ['Oliver Twist', 'Charles Dickens', 'Classics', 1838, 608, 'Penguin Classics'],
  ['Moby-Dick', 'Herman Melville', 'Classics', 1851, 720, 'Penguin Classics'],
  ['The Great Gatsby', 'F. Scott Fitzgerald', 'Classics', 1925, 180, 'Scribner'],
  ['To Kill a Mockingbird', 'Harper Lee', 'Fiction', 1960, 336, 'Harper Perennial'],
  ['1984', 'George Orwell', 'Science Fiction', 1949, 328, 'Penguin Books'],
  ['Animal Farm', 'George Orwell', 'Classics', 1945, 112, 'Penguin Books'],
  ['Brave New World', 'Aldous Huxley', 'Science Fiction', 1932, 288, 'Harper Perennial'],
  ['Fahrenheit 451', 'Ray Bradbury', 'Science Fiction', 1953, 256, 'Simon & Schuster'],
  ['Dune', 'Frank Herbert', 'Science Fiction', 1965, 688, 'Ace'],
  ['Foundation', 'Isaac Asimov', 'Science Fiction', 1951, 255, 'Bantam'],
  ['I, Robot', 'Isaac Asimov', 'Science Fiction', 1950, 224, 'Bantam'],
  ['Neuromancer', 'William Gibson', 'Science Fiction', 1984, 271, 'Ace'],
  ['The Left Hand of Darkness', 'Ursula K. Le Guin', 'Science Fiction', 1969, 304, 'Ace'],
  ['A Wizard of Earthsea', 'Ursula K. Le Guin', 'Fantasy', 1968, 183, 'Houghton Mifflin Harcourt'],
  ['The Hobbit', 'J.R.R. Tolkien', 'Fantasy', 1937, 310, 'Houghton Mifflin Harcourt'],
  [
    'The Fellowship of the Ring',
    'J.R.R. Tolkien',
    'Fantasy',
    1954,
    423,
    'Houghton Mifflin Harcourt',
  ],
  ["Harry Potter and the Philosopher's Stone", 'J.K. Rowling', 'Fantasy', 1997, 223, 'Bloomsbury'],
  ['A Game of Thrones', 'George R.R. Martin', 'Fantasy', 1996, 694, 'Bantam'],
  ['The Name of the Wind', 'Patrick Rothfuss', 'Fantasy', 2007, 662, 'DAW'],
  ['The Lion, the Witch and the Wardrobe', 'C.S. Lewis', 'Fantasy', 1950, 208, 'HarperCollins'],
  ['Gone Girl', 'Gillian Flynn', 'Mystery', 2012, 432, 'Crown'],
  ['The Girl with the Dragon Tattoo', 'Stieg Larsson', 'Mystery', 2005, 672, 'Vintage'],
  ['And Then There Were None', 'Agatha Christie', 'Mystery', 1939, 272, 'HarperCollins'],
  ['Murder on the Orient Express', 'Agatha Christie', 'Mystery', 1934, 256, 'HarperCollins'],
  ['The Hound of the Baskervilles', 'Arthur Conan Doyle', 'Mystery', 1902, 256, 'Penguin Classics'],
  ['The Da Vinci Code', 'Dan Brown', 'Thriller', 2003, 689, 'Doubleday'],
  ['The Silence of the Lambs', 'Thomas Harris', 'Thriller', 1988, 352, "St. Martin's Press"],
  ['Dracula', 'Bram Stoker', 'Horror', 1897, 418, 'Penguin Classics'],
  ['Frankenstein', 'Mary Shelley', 'Horror', 1818, 280, 'Penguin Classics'],
  ['The Shining', 'Stephen King', 'Horror', 1977, 447, 'Doubleday'],
  ['It', 'Stephen King', 'Horror', 1986, 1138, 'Viking'],
  ['Sapiens', 'Yuval Noah Harari', 'History', 2011, 464, 'Harper'],
  ['Guns, Germs, and Steel', 'Jared Diamond', 'History', 1997, 528, 'W. W. Norton'],
  ['A Brief History of Time', 'Stephen Hawking', 'Science', 1988, 256, 'Bantam'],
  ['The Selfish Gene', 'Richard Dawkins', 'Science', 1976, 360, 'Oxford University Press'],
  ['Cosmos', 'Carl Sagan', 'Science', 1980, 396, 'Random House'],
  ['On the Origin of Species', 'Charles Darwin', 'Science', 1859, 502, 'Penguin Classics'],
  ['Educated', 'Tara Westover', 'Biography', 2018, 352, 'Random House'],
  ['Steve Jobs', 'Walter Isaacson', 'Biography', 2011, 656, 'Simon & Schuster'],
  ['The Diary of a Young Girl', 'Anne Frank', 'Biography', 1947, 283, 'Bantam'],
  ['Long Walk to Freedom', 'Nelson Mandela', 'Biography', 1994, 656, 'Little, Brown'],
  ['Clean Code', 'Robert C. Martin', 'Technology', 2008, 464, 'Prentice Hall'],
  [
    'The Pragmatic Programmer',
    'Andrew Hunt;David Thomas',
    'Technology',
    1999,
    352,
    'Addison-Wesley',
  ],
  [
    'Design Patterns',
    'Erich Gamma;Richard Helm;Ralph Johnson;John Vlissides',
    'Technology',
    1994,
    395,
    'Addison-Wesley',
  ],
  [
    'Introduction to Algorithms',
    'Thomas H. Cormen;Charles E. Leiserson;Ronald L. Rivest;Clifford Stein',
    'Technology',
    1990,
    1312,
    'MIT Press',
  ],
  [
    'Designing Data-Intensive Applications',
    'Martin Kleppmann',
    'Technology',
    2017,
    616,
    "O'Reilly Media",
  ],
  ['Refactoring', 'Martin Fowler', 'Technology', 1999, 448, 'Addison-Wesley'],
  ['The Lean Startup', 'Eric Ries', 'Business', 2011, 336, 'Crown'],
  [
    'Thinking, Fast and Slow',
    'Daniel Kahneman',
    'Psychology',
    2011,
    499,
    'Farrar, Straus and Giroux',
  ],
  ['Atomic Habits', 'James Clear', 'Self-Help', 2018, 320, 'Avery'],
  [
    'The 7 Habits of Highly Effective People',
    'Stephen R. Covey',
    'Self-Help',
    1989,
    372,
    'Free Press',
  ],
  [
    'How to Win Friends and Influence People',
    'Dale Carnegie',
    'Self-Help',
    1936,
    288,
    'Simon & Schuster',
  ],
  ['The Alchemist', 'Paulo Coelho', 'Fiction', 1988, 208, 'HarperOne'],
  ['The Catcher in the Rye', 'J.D. Salinger', 'Fiction', 1951, 234, 'Little, Brown'],
  [
    'One Hundred Years of Solitude',
    'Gabriel García Márquez',
    'Fiction',
    1967,
    417,
    'Harper Perennial',
  ],
  ['The Kite Runner', 'Khaled Hosseini', 'Fiction', 2003, 371, 'Riverhead'],
  ['Beloved', 'Toni Morrison', 'Fiction', 1987, 324, 'Knopf'],
];

/** Builds a syntactically valid ISBN-13 (978 prefix + 9 digit body + check digit). */
function isbn13(index: number): string {
  const body = '978' + String(100000000 + index * 7919).slice(0, 9);
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return body + ((10 - (sum % 10)) % 10);
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

async function seedUsers() {
  const users = [
    {
      email: process.env.SEED_ADMIN_EMAIL ?? 'admin@bookstore.local',
      password: process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!12345',
      role: Role.ADMIN,
      firstName: 'Store',
      lastName: 'Admin',
    },
    {
      email: process.env.SEED_CUSTOMER_EMAIL ?? 'customer@bookstore.local',
      password: process.env.SEED_CUSTOMER_PASSWORD ?? 'Customer!12345',
      role: Role.CUSTOMER,
      firstName: 'Demo',
      lastName: 'Customer',
    },
  ];
  for (const u of users) {
    const existing = await prisma.user.findUnique({ where: { email: u.email } });
    if (existing) continue;
    await prisma.user.create({
      data: {
        email: u.email,
        passwordHash: await argon2.hash(u.password, { type: argon2.argon2id }),
        role: u.role,
        firstName: u.firstName,
        lastName: u.lastName,
      },
    });
  }
}

async function seedCatalog() {
  const publishers = new Map<string, string>();
  const authors = new Map<string, string>();
  const categories = new Map<string, string>();

  for (const [
    i,
    [title, authorNames, categoryName, year, pages, publisherName],
  ] of BOOKS.entries()) {
    if (!publishers.has(publisherName)) {
      const p = await prisma.publisher.upsert({
        where: { name: publisherName },
        update: {},
        create: { name: publisherName },
      });
      publishers.set(publisherName, p.id);
    }
    if (!categories.has(categoryName)) {
      const c = await prisma.category.upsert({
        where: { slug: slugify(categoryName) },
        update: {},
        create: { name: categoryName, slug: slugify(categoryName) },
      });
      categories.set(categoryName, c.id);
    }
    const authorIds: string[] = [];
    for (const name of authorNames.split(';')) {
      if (!authors.has(name)) {
        const existing = await prisma.author.findFirst({ where: { name } });
        const a = existing ?? (await prisma.author.create({ data: { name } }));
        authors.set(name, a.id);
      }
      authorIds.push(authors.get(name)!);
    }

    const isbn = isbn13(i);
    if (await prisma.book.findUnique({ where: { isbn } })) continue;

    const stock = i % 13 === 0 ? 0 : 5 + ((i * 7) % 40);
    const book = await prisma.book.create({
      data: {
        isbn,
        title,
        description: `${title} by ${authorNames.split(';').join(', ')}. A ${categoryName.toLowerCase()} title first published in ${year}.`,
        priceCents: (7 + ((i * 3) % 20)) * 100 + 99,
        currency: 'USD',
        coverUrl: `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg`,
        publishedAt: new Date(Date.UTC(year, 0, 1)),
        language: 'en',
        pageCount: pages,
        stock,
        publisherId: publishers.get(publisherName),
        authors: { create: authorIds.map((authorId, position) => ({ authorId, position })) },
        categories: { create: [{ categoryId: categories.get(categoryName)! }] },
      },
    });
    if (stock > 0) {
      await prisma.stockMovement.create({
        data: { bookId: book.id, delta: stock, reason: StockReason.SEED },
      });
    }
  }
}

async function main() {
  await seedUsers();
  await seedCatalog();
  const [books, users] = await Promise.all([prisma.book.count(), prisma.user.count()]);
  console.log(`Seed complete: ${books} books, ${users} users`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
